package cn.folddesk.live;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.net.*;
import android.os.SystemClock;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import org.json.JSONObject;
import java.io.IOException;
import java.net.Proxy;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

final class LiveBridge {
    private final MainActivity activity;
    private final WebView web;
    private final NativeVideoView nativeVideo;
    private final ProfileStore store;
    private final NoticeBridge noticeBridge;
    private final IncomingFile inbox;
    private final ConnectivityManager connectivity;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    // Only the idempotent, old session's /close goes here. It must not hold the
    // only bridge worker while Android is trying to resume a new foreground UI.
    private static final java.util.concurrent.ThreadPoolExecutor CLOSES=new java.util.concurrent.ThreadPoolExecutor(
            0,1,12L,java.util.concurrent.TimeUnit.SECONDS,new java.util.concurrent.ArrayBlockingQueue<>(2),
            new java.util.concurrent.ThreadPoolExecutor.DiscardOldestPolicy());
    private final AtomicBoolean closed = new AtomicBoolean();
    private final ConnectivityManager.NetworkCallback routeWatch;
    private final ConnectivityManager.NetworkCallback vpnWatch;
    private volatile DesktopRecording recording;
    // UI thread only. Replay a missed terminal WebView event for this recording ID only.
    private JSONObject lastRecordingResult;
    private String session;             // Worker thread only
    private volatile NativeStreamClient turbo;
    private volatile NativeStreamClient dialing;
    private void cancelDial(){
        NativeStreamClient candidate=dialing;
        if(candidate!=null)candidate.cancelDial();
    }
    private volatile boolean sessionOpen;
    private volatile boolean keyboardWanted;
    // 0 is normal text (including drafts), 1 follows the keyboard language,
    // 2 explicitly selects English and 3 explicitly waits for word selection.
    private volatile int directEditor;

    @SuppressWarnings("deprecation")
    @JavascriptInterface public String screenForm() {return activity.screenForm();}
    @JavascriptInterface public String imeLanguage() {
        if (closed.get() || paused || !sessionOpen) return "";
        try {
            InputMethodManager service=activity.getSystemService(InputMethodManager.class);
            android.view.inputmethod.InputMethodSubtype sub=service.getCurrentInputMethodSubtype();
            if (sub==null || !"keyboard".equalsIgnoreCase(sub.getMode())) return "";
            String tag=sub.getLanguageTag();
            if (tag==null || tag.isEmpty() || "und".equals(tag)) tag=sub.getLocale();
            if (tag==null || tag.isEmpty()) return "";
            return java.util.Locale.forLanguageTag(tag.replace('_','-')).getLanguage();
        } catch(RuntimeException unavailable) {return "";}
    }

    @JavascriptInterface public void directEditor(int mode,boolean refresh) {
        if (mode<0 || mode>3 || closed.get()) return;
        directEditor=mode;
        if(refresh)web.post(()->{
            if(closed.get() || !sessionOpen || paused || !keyboardWanted || !web.hasFocus()
                    || !activity.active() || directEditor!=mode) return;
            InputMethodManager service=activity.getSystemService(InputMethodManager.class);
            if(service!=null)service.restartInput(web);
        });
    }

    void configureEditor(android.view.inputmethod.EditorInfo info) {
        int mode=directEditor;
        if ((info.inputType & android.text.InputType.TYPE_MASK_CLASS)!=android.text.InputType.TYPE_CLASS_TEXT
                || !(mode==2 || (mode==1 && "en".equals(imeLanguage())))) return;
        info.inputType &= ~(android.text.InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
                | android.text.InputType.TYPE_TEXT_FLAG_AUTO_COMPLETE
                | android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                | android.text.InputType.TYPE_TEXT_FLAG_CAP_WORDS);
        info.inputType |= android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS;
        if(mode==2)info.imeOptions |= android.view.inputmethod.EditorInfo.IME_FLAG_FORCE_ASCII;
    }
    private volatile boolean guarded;    // Polling guards pairing and the entire media session
    private volatile int preparingAttempt;
    private volatile int lifecycle;
    private volatile String sessionPeer="";
    private volatile boolean paused;
    private volatile int standbySeconds;
    private final java.util.concurrent.atomic.AtomicInteger imageTurn=new java.util.concurrent.atomic.AtomicInteger();
    private final StandbyWindow standbyWindow=new StandbyWindow();
    private final android.os.Handler standbyTimer=new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable endStandby=()->expireStandby();
    private final Runnable verifyStandby=()->{if(!standbyWindow.confirmed())expireStandby();};
    private Network preparedDiscovery;
    private final DirectRoutes mediaRoute=new DirectRoutes();
    private int micRequest;
    private int scanRequest;
    final LayoutFile layoutFile=new LayoutFile();
    private volatile String sessionEndpoint;
    private volatile DiscoveryClient discovery;
    private long micGrantUntil;

    LiveBridge(MainActivity activity, WebView web, NativeVideoView nativeVideo) {
        this.activity=activity; this.web=web; this.nativeVideo=nativeVideo;
        store=new ProfileStore(activity);
        MainActivity.resumeTicket.attach(new StandbyReturnStore(activity));
        inbox=new IncomingFile(activity);
        noticeBridge=new NoticeBridge(activity,store,this::reply);
        connectivity=(ConnectivityManager)activity.getSystemService(Context.CONNECTIVITY_SERVICE);
        routeWatch=new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) { changed(); }
            @Override public void onLost(Network n) { changed(); }
            @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) {
                if (c!=null && c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) unsafeRoute();
                else changed();
            }
            private void changed() {
                // Never query ConnectivityManager from a binder callback.
                if (!closed.get()) web.post(() -> {
                    web.removeCallbacks(routeCheck);
                    web.postDelayed(routeCheck, 420);
                });
            }
        };
        connectivity.registerDefaultNetworkCallback(routeWatch);
        vpnWatch=new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) {
                unsafeRoute();
            }
        };
        connectivity.registerNetworkCallback(new NetworkRequest.Builder()
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                .addTransportType(NetworkCapabilities.TRANSPORT_VPN).build(),vpnWatch);
    }

    private volatile Network liveNetwork;
    private volatile int turboGeneration;
    private final Runnable routeCheck=this::checkRoute;
    private Network missingDefault;
    private long retryUntil;
    private void unsafeRoute() {
        activity.runOnUiThread(()-> {
            if(!closed.get()) {
                MainActivity.resumeTicket.clear();
                emit("window.foldDeskUnsafeRoute && window.foldDeskUnsafeRoute()");
                if(guarded || preparingAttempt!=0) abort("检测到应用可见的 VPN，已停止媒体和远控");
            }
        });
    }
    private void checkRoute() {
        if(closed.get() || !activity.active())return;
        Network net;
        try { net=physical(); }
        catch(Exception ex) {
            if(ex.getMessage()!=null && ex.getMessage().contains("VPN")){unsafeRoute();return;}
            // A transient missing default does not mean a still-bound, verified
            // physical network has gone away. Never extend this deadline.
            Network bound=liveNetwork;
            NetworkCapabilities old=bound==null?null:connectivity.getNetworkCapabilities(bound);
            if(sessionOpen && old!=null && old.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    && !old.hasTransport(NetworkCapabilities.TRANSPORT_VPN)){
                long now=SystemClock.elapsedRealtime();
                if(!bound.equals(missingDefault)){
                    missingDefault=bound;
                    retryUntil=now+1800L;
                }
                if(now<retryUntil){
                    web.removeCallbacks(routeCheck);
                    web.postDelayed(routeCheck,Math.min(450L,retryUntil-now));
                    return;
                }
            }
            missingDefault=null;
            if(sessionOpen) emit("window.foldDeskNetworkChanged && window.foldDeskNetworkChanged(false)");
            return;
        }
        missingDefault=null;
        Network bound=liveNetwork;
        NativeStreamClient active=turbo;
        if(bound!=null && !net.equals(bound) && sessionOpen) {
            // Wi-Fi Assist may change the default while our bound LAN WSS is still healthy.
            NetworkCapabilities old=connectivity.getNetworkCapabilities(bound);
            if(active!=null && old!=null && old.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    && old.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    && !old.hasTransport(NetworkCapabilities.TRANSPORT_VPN) && active.recentReply())return;
            emit("window.foldDeskNetworkChanged && window.foldDeskNetworkChanged(true)");
        } else if(!sessionOpen) emit("window.foldDeskNetworkReady && window.foldDeskNetworkReady()");
    }

    private Network physical() throws IOException {
        Network net=connectivity.getActiveNetwork();
        NetworkCapabilities cap=net == null ? null : connectivity.getNetworkCapabilities(net);
        if (cap != null && (!cap.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                || cap.hasTransport(NetworkCapabilities.TRANSPORT_VPN))) throw new IOException("请使用可验证的非 VPN 网络，并在系统 VPN 中排除本应用");
        for (Network available : connectivity.getAllNetworks()) {
            NetworkCapabilities c=connectivity.getNetworkCapabilities(available);
            if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) throw new IOException("检测到应用可见的 VPN，请先退出 VPN 或在系统中排除本应用");
        }
        if (cap == null) throw new IOException("正在等待手机网络就绪");
        return net;
    }

    private long lastKeyTick;
    @JavascriptInterface public void keyTick() {
        long now = SystemClock.elapsedRealtime();
        if (closed.get() || now - lastKeyTick < 45) return;
        lastKeyTick = now;
        web.post(() -> {
            if (!closed.get() && activity.active() && activity.sourceAllowed(web)) {
                web.performHapticFeedback(android.view.HapticFeedbackConstants.KEYBOARD_TAP);
            }
        });
    }

    @JavascriptInterface public int noticeMask() {
        if (closed.get() || !sessionOpen || !NoticeStore.remembered(activity)) return 0;
        try {
            JSONObject profile=store.get();
            if (!profile.has("token") || sessionPeer.isEmpty() || !sessionPeer.equals(profile.optString("fingerprint"))
                    || (sessionEndpoint==null && !(NoticeStore.away(activity) && ComputerProfile.useDiscovery(profile)))
                    || !NoticeChannels.checkPermissions(activity).canPostTasks) return 0;
            return NoticeStore.filter(activity);
        } catch (Exception invalid) { return 0; }
    }

    @JavascriptInterface public boolean receiveStandbyNotice(String raw) {
        if (raw==null || raw.length()>4096 || !paused || activity.isFinishing()
                || !standbyWindow.within(SystemClock.elapsedRealtime()) || noticeMask()==0) return false;
        try {
            JSONObject packet=new JSONObject(raw);
            String epoch=packet.getString("epoch");
            if (!"standbyNotice".equals(packet.getString("type")) || packet.getInt("id")<=0
                    || !epoch.matches("[A-Za-z0-9_-]{16}") || !physical().equals(liveNetwork) || !paused) return false;
            return NoticeDelivery.post(activity.getApplicationContext(),epoch,packet.getJSONObject("item"),
                    true,"后台保持连接").posted;
        } catch (Exception bad) { return false; }
    }

    @JavascriptInterface public boolean turboSend(String json) {
        if (closed.get() || !sessionOpen || json == null || json.length() > 1024) return false;
        NativeStreamClient client = turbo;
        if(paused)try {
            JSONObject m=new JSONObject(json);
            String type=m.optString("type");
            if(!"release".equals(type) && !"standby".equals(type) && !"disconnect".equals(type)
                    && !("microphone".equals(type) && !m.optBoolean("enabled",true)))return false;
        }catch(Exception invalid){return false;}
        return client != null && client.sendText(json);
    }

    @JavascriptInterface public void setVideoViewport(int left, int top, int width, int height,
                                                      float zoom, float anchorX, float anchorY) {
        if (closed.get() || nativeVideo == null || width <= 0 || height <= 0
                || width > 8192 || height > 8192 || left < -8192 || top < -8192 || left > 8192 || top > 8192
                || !(zoom >= 1 && zoom <= 5 && anchorX >= 0 && anchorX <= 1 && anchorY >= 0 && anchorY <= 1)) return;
        nativeVideo.setStageRect(left, top, width, height, zoom, anchorX, anchorY);
    }

    @JavascriptInterface public void call(int id,String op,String args) {
        if (id <= 0 || args == null || op == null || args.length() > 131072 || op.length()>16) return;
        activity.runOnUiThread(() -> {
            if (closed.get() || !activity.sourceAllowed(web)) return;
            if ("screenMode".equals(op)){
                try{
                    JSONObject msg=new JSONObject(args);
                    if(msg.has("mode"))activity.getSharedPreferences("screen",Context.MODE_PRIVATE).edit()
                        .putString("mode",checkedMode(msg.optString("mode"))).apply();
                    reply(id,new JSONObject().put("mode",screenMode()),null);
                }catch(Exception error){reply(id,null,"无法保存无屏偏好");}
                return;
            }
            if (op.startsWith("rec")) {
                recordingRequest(id,op,args);
                return;
            }
            if ("layoutFile".equals(op)) {
                try {layoutFile.start(activity,id,new JSONObject(args));}
                catch (Exception e) {reply(id,null,"无法打开系统文件选择器");}
                return;
            }
            if ("layouts".equals(op)) {
                if (!activity.active() || !sessionOpen || discovery!=null || sessionEndpoint==null) {
                    reply(id,null,"请先直连已配对电脑，再同步布局");
                    return;
                }
                final int epoch=lifecycle;
                final String address=sessionEndpoint;
                final Object current=turbo;
                // Separate from the control worker to avoid delaying disconnect.
                activity.phoneImage.execute(() -> {
                    try {
                        checkEpoch(epoch);
                        Network net=physical();
                        PinnedHttps.ImageGuard guard=()->{
                            checkEpoch(epoch);
                            if (!sessionOpen || address!=sessionEndpoint || current!=turbo || !net.equals(physical()))
                                throw new IOException("连接已变化，请重新打开电脑备份");
                        };
                        JSONObject profile=store.get();
                        String data=PinnedHttps.layout(url->net.openConnection(url,Proxy.NO_PROXY),address,
                                profile.getString("fingerprint"),profile.getString("token"),args,guard);
                        guard.check();
                        reply(id,new JSONObject(data),null);
                    } catch(IOException e) {reply(id,null,e.getMessage());}
                    catch(Exception e) {reply(id,null,"未确认电脑备份，请稍后重试");}
                });
                return;
            }
            if (op.startsWith("image")) {
                imageRequest(id,op,args);
                return;
            }
            if (NoticeBridge.handles(op)) {
                noticeBridge.handleOnUiThread(id,op,args);
                return;
            }
            if ("standbyLimit".equals(op)) {
                try {
                    int seconds=new JSONObject(args).getInt("seconds");
                    if(!paused && sessionOpen && activity.active() && seconds>=0 && seconds<=1800)
                        standbySeconds=seconds;
                    reply(id,new JSONObject(),null);
                } catch(Exception invalid) {reply(id,null,"无效的后台保持时长");}
                return;
            }
            if ("resumeTicket".equals(op)) {
                if(!paused && activity.active() && sessionOpen && activity.allowAutoConnect())try {
                    MainActivity.resumeTicket.record(sessionPeer,new JSONObject(args).optString("value"));
                } catch(org.json.JSONException ignored) {}
                reply(id,new JSONObject(),null);
                return;
            }
            if ("stopAuto".equals(op)) {
                activity.setAutoConnect(false);
                preparingAttempt=0;
                lifecycle++;
                cancelDial();
                DiscoveryClient pending=discovery;
                if(pending!=null)pending.close();
                worker.execute(this::closeSession);
                reply(id,new JSONObject(),null);
                return;
            }
            if ("startAuto".equals(op)) {
                activity.setAutoConnect(true);
                reply(id,new JSONObject(),null);
                return;
            }
            if ("cancelPrepare".equals(op)) {
                try {
                    int attempt=new JSONObject(args).getInt("attempt");
                    if (attempt>0 && preparingAttempt==attempt) {
                        preparingAttempt=0;
                        lifecycle++;
                        cancelDial();
                        DiscoveryClient pending=discovery;
                        if(pending!=null)pending.close();
                        worker.execute(this::closeSession);
                    }
                    reply(id,new JSONObject(),null);
                } catch(org.json.JSONException invalid) { reply(id,null,"无效的连接请求"); }
                return;
            }
            if ("scan".equals(op)) {
                if (!activity.active() || guarded || sessionOpen || scanRequest!=0) {
                    reply(id,null,"请先断开当前会话，再扫描电脑二维码"); return;
                }
                try {
                    String mode=new JSONObject(args).getString("mode");
                    if (!"image".equals(mode) && !"camera".equals(mode)) throw new IOException();
                    scanRequest=id;
                    activity.openScan("image".equals(mode));
                } catch(Exception unavailable) {
                    scanRequest=0; reply(id,null,"无法打开本机扫码功能");
                }
                return;
            }
            if ("turboMic".equals(op)||"turboLead".equals(op)||"turboTalk".equals(op)||"audioPlayback".equals(op)){
                try{
                    NativeStreamClient client=turbo;
                    JSONObject cmd=new JSONObject(args);
                    if(!sessionOpen||client==null||!activity.active())throw new IllegalStateException();
                    if("turboTalk".equals(op)){
                        client.sounds.voiceRequest(cmd.getBoolean("enabled"));
                    }else if("turboMic".equals(op)||"turboLead".equals(op)){
                        if(!takeMicGrant()||activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED)
                            throw new SecurityException();
                        boolean guardedVoice="turboLead".equals(op);
                        client.sounds.microphone(guardedVoice||cmd.optBoolean("auto"),guardedVoice);
                    }else client.sounds.playback(cmd.getBoolean("enabled"));
                    reply(id,new JSONObject(),null);
                }catch(Exception ex){reply(id,null,"无法打开声音设备，请检查使用权限和直连状态");}
                return;
            }
            if ("micDisarm".equals(op)) {
                NativeStreamClient owner=turbo;
                if(owner!=null)owner.sounds.stopMic();
                micGrantUntil=0;
                // A cancelled permission dialog must not grant a later session access.
                finishMicPermission(false);
                reply(id,new JSONObject(),null);
                return;
            }
            if ("keyboard".equals(op)) {
                setKeyboard(id,args);
                return;
            }
            if ("micPermit".equals(op)) {
                if (!activity.active() || !sessionOpen || micRequest != 0) { reply(id,null,"当前无法申请麦克风"); return; }
                micRequest=id;
                if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED) finishMicPermission(true);
                else {
                    boolean manual=false;
                    try{manual=!new JSONObject(args).optBoolean("auto",true);}catch(Exception ignored){}
                    if(manual)activity.askForMic();else finishMicPermission(false);
                }
                return;
            }
            boolean checkingDuringPermission = "route".equals(op) && activity.awaitingSystemMicPrompt();
            if (!activity.active() && !"close".equals(op) && !"turboClose".equals(op) && !checkingDuringPermission) {
                reply(id,null,"直连仅在前台运行"); return;
            }
            if ("wake".equals(op)) try {
                int attempt=new JSONObject(args).getInt("attempt");
                if(attempt<=0 || preparingAttempt!=0 || guarded || sessionOpen || scanRequest!=0) {
                    reply(id,null,"请先结束当前连接或配对");return;
                }
                preparingAttempt=attempt;
            } catch(org.json.JSONException invalid) {reply(id,null,"无效的唤醒请求");return;}
            if ("route".equals(op)) try {
                JSONObject data=new JSONObject(args);
                if(data.optBoolean("prepare")) {
                    int attempt=data.getInt("attempt");
                    if(attempt<=0) {reply(id,null,"当前无法准备新连接");return;}
                    preparingAttempt=attempt;
                }
            } catch(org.json.JSONException invalid) {reply(id,null,"无效的连接请求");return;}
            int epoch=lifecycle;
            worker.execute(() -> {
                try { reply(id,run(op,new JSONObject(args),epoch),null); }
                catch (PinnedHttps.Busy busy) {
                    if("offer".equals(op))reply(id,null,busy.getMessage(),"session_busy");
                    else reply(id,null,busy.getMessage());
                }
                catch (IOException error) { reply(id,null,error.getMessage()); }
                catch (Exception error) { reply(id,null,"wake".equals(op) ? "无法读取本机配对或网络状态，已停止唤醒（W0）" : "无法读取配对或电脑数据，请检查输入并重新配对"); }
                finally { if ("wake".equals(op) && epoch==lifecycle) preparingAttempt=0; }
            });
        });
    }

    private void setKeyboard(int id,String args) {
        try {
            Object value=new JSONObject(args).opt("show");
            if (!(value instanceof Boolean)) {
                reply(id,null,"无效的键盘操作");
                return;
            }
            boolean show=(Boolean)value;
            keyboardWanted=show;
            InputMethodManager ime=(InputMethodManager)activity.getSystemService(Context.INPUT_METHOD_SERVICE);
            boolean accepted=false;
            if (ime!=null && activity.active() && web.getWindowToken()!=null) {
                if (show && sessionOpen && web.hasWindowFocus()) {
                    web.requestFocus();
                    accepted=ime.showSoftInput(web,0);
                    web.postDelayed(() -> {
                        if (keyboardWanted && !closed.get() && activity.active() && sessionOpen && web.hasWindowFocus()) {
                            web.requestFocus();
                            ime.showSoftInput(web,0);
                        }
                    }, 90);
                } else if (!show) {
                    ime.hideSoftInputFromWindow(web.getWindowToken(),0);
                }
            }
            reply(id,new JSONObject().put("shown",accepted),null);
        } catch (org.json.JSONException invalid) {
            reply(id,null,"无效的键盘操作");
        }
    }

    private JSONObject run(String op,JSONObject args,int epoch) throws Exception {
        if ("forget".equals(op)) { MainActivity.resumeTicket.clear(); closeSession(); NoticeBridge.stopForUnpair(activity); store.forget(); return new JSONObject(); }
        if ("receiveFile".equals(op)) {
            return inbox.handle(args,()->!closed.get() && epoch==lifecycle && sessionOpen && !paused);
        }
        // Teardown and steady-state route checks must not wait on keystore I/O.
        if ("close".equals(op) || "turboClose".equals(op)) {
            if ("turboClose".equals(op) ? args.optInt("owner",-1)==turboGeneration : args.optString("id").equals(session)) closeSession();
            return new JSONObject();
        }
        if (closed.get() || epoch != lifecycle) throw new IOException("会话已取消");
        if ("videoRepair".equals(op)) {
            NativeStreamClient owner=turbo;
            if(!paused && sessionOpen && owner!=null && args.optInt("owner",-1)==turboGeneration)
                owner.repairDecoder(args.getInt("rendered"));
            return new JSONObject();
        }
        if ("route".equals(op) && !args.optBoolean("prepare")) {
            Network current=physical();
            if(args.optBoolean("returning") && (!sessionOpen || !current.equals(liveNetwork)))
                throw new IOException("后台期间连接已改变，正在重新直连");
            return new JSONObject().put("discoverIce",false);
        }
        JSONObject p=store.get();
        if ("profile".equals(op)) return ComputerProfile.publicFields(p,activity.allowAutoConnect());
        if ("discoverPref".equals(op)) {
            if(!p.has("token") || !(args.opt("allow") instanceof Boolean))throw new IOException("请先配对电脑");
            p.put("localDiscovery",args.getBoolean("allow"));
            store.save(p);
            NoticeStore.routeChange(activity);
            return ComputerProfile.publicFields(p,activity.allowAutoConnect());
        }
        if ("endpoint".equals(op)) {
            if (!p.has("token") || session != null || turbo != null) throw new IOException("请先配对并断开会话，再更换地址");
            String address=PinnedHttps.endpoint(args.getString("endpoint"));
            p.put("endpoint",address).put("manual",address);
            if (PinnedHttps.isPrivateLanEndpoint(address)) {
                p.put("lan",address);
            }
            store.save(p);
            NoticeStore.routeChange(activity);
            return ComputerProfile.publicFields(p,activity.allowAutoConnect());
        }

        Network net=physical();
        if ("wake".equals(op)) {
            int attempt=args.getInt("attempt");
            if(!p.has("token") || !ComputerProfile.useDiscovery(p) || session!=null || turbo!=null ||
                    sessionOpen || guarded || attempt!=preparingAttempt)
                throw new IOException("请先配对电脑、启用外网直连并结束当前连接");
            return WakeRequest.run(net,p,args,activity::runOnUiThread,
                () -> activity.active() && activity.sourceAllowed(web),
                () -> {
                    checkEpoch(epoch);
                    if(preparingAttempt!=attempt || !net.equals(physical()))
                        throw new IOException("手机网络或连接已改变，已停止等待，不会重发");
                }, client -> discovery=client,
                state -> emit("window.foldDeskWakeProgress && window.foldDeskWakeProgress("
                    +attempt+","+JSONObject.quote(state)+")"));
        }
        if ("turboConnect".equals(op)) {
            return connectTurbo(net, p, epoch, switchProof(p,args));
        }
        if ("route".equals(op)) {
            boolean discover=false;
            if (session != null || turbo != null)
                throw new IOException("请先结束当前连接");
            if (ComputerProfile.useDiscovery(p)) {
                boolean mobile=isCellular(net);
                String pin=p.getString("fingerprint");
                java.util.List<String> candidates=ComputerProfile.ordered(p,mobile,null);
                if(mobile){
                    // Never broaden the cellular probe to a stored home LAN address.
                    candidates.clear();
                    String wan=p.optString("manual");
                    if(wan.isEmpty())wan=p.optString("wan");
                    if(!wan.isEmpty())candidates.add(wan);
                }
                final int attempt=args.getInt("attempt");
                RouteRace.Guard guard=()->{
                    checkEpoch(epoch);
                    if(attempt!=preparingAttempt || !net.equals(physical()))
                        throw new IOException("手机网络发生变化，正在重新连接");
                };
                try {
                    long now=SystemClock.elapsedRealtime();
                    String preferred=mediaRoute.recent(net,pin,candidates,now);
                    if(candidates.size()>1 || preferred==null){
                        if(preferred!=null && p.optString("manual").isEmpty()){
                            candidates.remove(preferred);
                            candidates.add(0,preferred);
                        }
                        String matched=DirectRoutes.select(candidates,url->net.openConnection(url,Proxy.NO_PROXY),pin,guard);
                        guard.check();
                        mediaRoute.success(net,pin,matched,SystemClock.elapsedRealtime());
                    }
                } catch(PinnedHttps.Unreachable unavailable){discover=true;}
                guard.check();
            }
            preparedDiscovery=discover?net:null;
            return new JSONObject().put("discoverIce",discover);
        }
        if ("pair".equals(op)) {
            String endpoint=PinnedHttps.endpoint(args.getString("endpoint"));
            JSONObject candidate=new JSONObject().put("endpoint",endpoint).put("fingerprint",args.getString("fingerprint"))
                .put("code",args.getString("code"));
            return pairComputer(net,p,candidate,epoch);
        }
        if ("offer".equals(op)) {
            if (!p.has("token") || !"offer".equals(args.optString("type")) || session != null || turbo != null) throw new IOException("请先配对并断开已有会话");
            String offer=args.getString("sdp");
            if (!offer.startsWith("v=0") || offer.length()>100000) throw new IOException("本机媒体请求无效");
            guarded=true;
            try {
                JSONObject payload=new JSONObject().put("type","offer").put("sdp",offer).put("deviceName",phoneName()).put("screen",requestedDesktop());
                String change=switchProof(p,args);
                if(change.matches("[0-9a-f]{32}"))payload.put("switch",change);
                JSONObject answer=sendOffer(net,p,payload,epoch);
                String id=answer.getString("id"), sdp=answer.getString("sdp");
                if (id.isEmpty() || id.length()>160 || !"answer".equals(answer.getString("type")) || !sdp.startsWith("v=0")) throw new IOException("电脑媒体响应无效");
                session=id; liveNetwork=net; sessionPeer=p.getString("fingerprint"); sessionOpen=true;
                if (closed.get() || epoch!=lifecycle) {closeSession(); throw new IOException("会话已取消");}
                if(!net.equals(physical()))throw new IOException("手机网络发生变化，正在重新连接");
                String previous=p.toString();
                if(sessionEndpoint!=null) {
                    p.put("endpoint",sessionEndpoint);
                    p.remove("manual");
                    ComputerProfile.updateRoutes(p,answer);
                    ComputerProfile.rememberDiscovery(p,answer);
                }
                if (!previous.equals(p.toString())) store.save(p);
                preparingAttempt=0;
                return new JSONObject().put("id",id).put("type","answer").put("sdp",sdp)
                    .put("usedDiscovery",sessionEndpoint==null);
            } catch(Exception e) {closeSession(); throw e;}
        }
        throw new IOException("无效的工作台请求");
    }

    private JSONObject connectTurbo(Network net, JSONObject p, int epoch, String change) throws Exception {
        if (nativeVideo == null || !p.has("token") || session != null || turbo != null) {
            return new JSONObject().put("supported", false);
        }
        if (isCellular(net) && p.optString("wan").isEmpty() && p.optString("manual").isEmpty()) {
            return new JSONObject().put("supported", false);
        }
        String pin = p.getString("fingerprint");
        String token = p.getString("token");
        String phone = phoneName();
        guarded = true;
        try {
            final int owner=++turboGeneration;
            NativeStreamClient.Listener listener = new NativeStreamClient.Listener() {
                @Override public void onControlMessage(JSONObject packet) {
                    if(owner!=turboGeneration || epoch!=lifecycle)return;
                    if ("standbyNotice".equals(packet.optString("type"))) {
                        NativeStreamClient client=turbo;
                        if (client!=null && receiveStandbyNotice(packet.toString()) && paused
                                && client==turbo && owner==turboGeneration && epoch==lifecycle) try {
                            client.sendText(new JSONObject().put("type","noticeAck").put("id",packet.getInt("id"))
                                    .put("noticeId",packet.getJSONObject("item").getString("id")).toString());
                        } catch (Exception ignored) {}
                        return;
                    }
                    emitTurbo(owner,epoch,"window.foldDeskTurboMessage && window.foldDeskTurboMessage(" + packet.toString() + ","+owner+")");
                }
                @Override public void onTelemetry(JSONObject stats) {
                    if(owner!=turboGeneration || epoch!=lifecycle)return;
                    emitTurbo(owner,epoch,"window.foldDeskTurboTelemetry && window.foldDeskTurboTelemetry(" + stats.toString() + ","+owner+")");
                }
                @Override public void onClosed(String reason) {
                    // Resolve ownership on the same serial worker that commits dials.
                    // A failed candidate cannot close a different or newer session.
                    final NativeStreamClient lost=turbo;
                    if(lost==null || owner!=turboGeneration || epoch!=lifecycle)return;
                    try { worker.execute(()->{
                        if(lost!=turbo || owner!=turboGeneration || epoch!=lifecycle)return;
                        activity.setWebViewTransparent(web,false);
                        turbo = null;
                        sessionOpen = false;
                        guarded = false;
                        emitTurbo(owner,epoch,"window.foldDeskTurboClosed && window.foldDeskTurboClosed(" + JSONObject.quote(reason) + ","+owner+")");
                    }); } catch(java.util.concurrent.RejectedExecutionException disposed) { /* Activity destroyed */ }
                }
            };
            String matched = ComputerProfile.reachable(p, isCellular(net), preferredAddress(net,p), address -> {
                checkEpoch(epoch);
                if (!net.equals(physical())) throw new IOException("手机网络发生变化");
                NativeStreamClient candidate = new NativeStreamClient(nativeVideo, listener);
                dialing=candidate;
                try {
                    checkEpoch(epoch);
                    candidate.desktopMode=requestedDesktop();
                    if(change.matches("[0-9a-f]{32}"))candidate.switchProof=change;
                    candidate.connect(net, address, pin, token, phone);
                    checkEpoch(epoch);
                    mediaRoute.success(net,pin,address,SystemClock.elapsedRealtime());
                    turbo = candidate;
                    sessionEndpoint = address;
                    return address;
                } catch (Exception err) {
                    candidate.close();
                    checkEpoch(epoch);
                    // A verified host that declined WSS is reachable. Try WebRTC
                    // there once instead of repeating /stream on every old address.
                    if(candidate.reachedHost()){
                        mediaRoute.success(net,pin,address,SystemClock.elapsedRealtime());
                        throw new IOException("极速通道未建立",err);
                    }
                    mediaRoute.failed(net,pin,address);
                    throw new PinnedHttps.Unreachable(err.getMessage(), err instanceof IOException ? (IOException) err : new IOException(err));
                } finally {dialing=null;}
            });
            checkEpoch(epoch);
            if (!net.equals(physical())) throw new IOException("手机网络发生变化");
            if (turbo==null || !turbo.connected()) throw new IOException("极速通道已结束");
            liveNetwork=net;
            sessionPeer=pin;
            sessionOpen = true;
            preparingAttempt = 0;
            activity.setWebViewTransparent(web,true);
            String previous = p.toString();
            if (matched != null) {
                p.put("endpoint", matched);
                p.remove("manual");
                if (!isCellular(net) && !matched.equals(p.optString("wan"))) {
                    p.put("lan", matched);
                }
            }
            if (!previous.equals(p.toString())) store.save(p);
            return new JSONObject().put("supported", true).put("transport", "turbo").put("owner",owner);
        } catch (Exception fallback) {
            closeSession();
            checkEpoch(epoch);
            if (!net.equals(physical())) throw new IOException("手机网络发生变化，正在重新连接");
            for(Throwable reason=fallback;reason!=null;reason=reason.getCause()){
                if(reason instanceof java.security.cert.CertificateException)
                    throw new IOException("电脑证书指纹核验失败，已停止直连");
            }
            return new JSONObject().put("supported", false);
        }
    }

    private void checkEpoch(int epoch) throws IOException {
        if (closed.get() || epoch!=lifecycle) throw new IOException("会话已取消");
    }

    private String switchProof(JSONObject p,JSONObject args) {
        String proof=args.optString("switch");
        return proof.matches("[0-9a-f]{32}") ? proof :
                MainActivity.resumeTicket.forReturn(p.optString("fingerprint"), SystemClock.elapsedRealtime());
    }

    private String preferredAddress(Network net,JSONObject profile) {
        return mediaRoute.recent(net,profile.optString("fingerprint"),
                ComputerProfile.ordered(profile,isCellular(net),null),SystemClock.elapsedRealtime());
    }

    private JSONObject sendOffer(Network net,JSONObject profile,JSONObject payload,int epoch) throws Exception {
        long deadline=SystemClock.elapsedRealtime()+19000;
        boolean publicRoute=ComputerProfile.useDiscovery(profile) && (net.equals(preparedDiscovery) ||
                (isCellular(net) && profile.optString("wan").isEmpty() && profile.optString("manual").isEmpty()));
        while (true) {
            checkEpoch(epoch);
            if (!net.equals(physical())) throw new IOException("手机网络发生变化，请重新连接");
            try {
                if (publicRoute) {
                    JSONObject response=publicOffer(net,profile,payload,epoch);
                    if (response.optBoolean("busy",false)) {
                        int seconds=response.optInt("retryAfter",0);
                        throw new PinnedHttps.Busy(seconds>=1 && seconds<=3 ? seconds : 0);
                    }
                    return response;
                }
                return ComputerProfile.reachable(profile,isCellular(net),preferredAddress(net,profile),address->{
                    checkEpoch(epoch);
                    JSONObject response=new JSONObject(post(net,address,profile,"/offer",payload));
                    mediaRoute.success(net,profile.getString("fingerprint"),address,SystemClock.elapsedRealtime());
                    sessionEndpoint=address;
                    return response;
                });
            } catch(PinnedHttps.Unreachable unreachable) {
                if(publicRoute || !ComputerProfile.useDiscovery(profile)) throw unreachable;
                publicRoute=true;
            } catch(PinnedHttps.Busy busy) {
                long delay=busy.retryAfter*1000L;
                if(delay==0 || SystemClock.elapsedRealtime()+delay>=deadline) throw busy;
                for(long until=SystemClock.elapsedRealtime()+delay;SystemClock.elapsedRealtime()<until;) {
                    checkEpoch(epoch);
                    Thread.sleep(Math.min(200, Math.max(1,until-SystemClock.elapsedRealtime())));
                }
            }
        }
    }

    private JSONObject publicOffer(Network net,JSONObject profile,JSONObject body,int epoch) throws Exception {
        checkEpoch(epoch);
        String token=profile.getString("token");
        DiscoveryClient candidate=new DiscoveryClient(token,profile.getString("fingerprint"));
        discovery=candidate;
        sessionEndpoint=null;
        try {
            long seq=Math.max(System.currentTimeMillis(),profile.optLong("discoveryCounter",0)+1);
            if(seq<1 || seq>=9007199254740992L)throw new IOException("配对记录无效，请重新配对");
            profile.put("discoveryCounter",seq);
            store.save(profile);
            JSONObject response=candidate.offer(net,token,body,seq,()->{
                checkEpoch(epoch);
                if(!net.equals(physical()))throw new IOException("手机网络发生变化，请重新连接");
            });
            candidate.close();
            return response;
        } catch(Exception error) {
            candidate.close(); discovery=null;
            if(error instanceof IOException)throw error;
            throw new IOException("公共信令未能通过配对身份校验");
        }
    }

    private boolean isCellular(Network net) {
        NetworkCapabilities caps=connectivity.getNetworkCapabilities(net);
        return caps!=null && caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
    }

    private String phoneName() {
        try {
            String name=ComputerProfile.displayName(android.provider.Settings.Global.getString(
                    activity.getContentResolver(),android.provider.Settings.Global.DEVICE_NAME));
            if (!name.isEmpty()) return name;
        } catch (RuntimeException ignored) { /* Some phone vendors restrict this setting. */ }
        String model=ComputerProfile.displayName(android.os.Build.MODEL);
        return model.isEmpty() ? "Android 手机" : model;
    }

    private JSONObject pairComputer(Network net,JSONObject previous,JSONObject candidate,int epoch) throws Exception {
        if (session!=null || turbo!=null) throw new IOException("请先断开电脑");
        String pin=PinnedHttps.fingerprint(candidate.getString("fingerprint"));
        String code=candidate.optString("code","").trim();
        boolean existing=previous.has("token");
        boolean routeOnly=candidate.optBoolean("routeOnly",false) || code.isEmpty();
        if (!existing && routeOnly) throw new IOException("此二维码仅用于已配对手机更新地址，请先用配对二维码完成首次配对");
        if (!existing && !code.matches("(?i)(?:[0-9a-f]{16}|[0-9a-f]{4}(?:-[0-9a-f]{4}){3})")) throw new IOException("请输入电脑显示的一次性配对码");
        if (existing && !pin.equals(previous.optString("fingerprint"))) throw new IOException("与已配对电脑的证书不同。更换电脑前请先解除原配对。");
        JSONObject dest=new JSONObject().put("endpoint",PinnedHttps.endpoint(candidate.has("lan") ? candidate.getString("lan") : candidate.getString("endpoint")));
        ComputerProfile.updateRoutes(dest,candidate);
        return ComputerProfile.reachable(dest,isCellular(net),address->{
            checkEpoch(epoch);
            JSONObject saved=existing ? previous : new JSONObject();
            if (existing) {
                PinnedHttps.checkIdentity(url->net.openConnection(url,Proxy.NO_PROXY),address,pin);
            } else {
                JSONObject request=new JSONObject().put("code",code).put("deviceName",phoneName());
                String body=PinnedHttps.post(url->net.openConnection(url,Proxy.NO_PROXY),address,pin,"/pair",request.toString(),null);
                JSONObject authenticated=new JSONObject(body);
                String token=authenticated.getString("token");
                if (token.length()<22 || token.length()>2048 || !token.matches("[A-Za-z0-9._~+/=-]+")) throw new IOException("电脑配对响应无效");
                saved.put("token",token);
                ComputerProfile.rememberDiscovery(saved,authenticated);
            }
            saved.put("endpoint",address).put("fingerprint",pin);
            saved.remove("manual");
            ComputerProfile.updateRoutes(saved,candidate);
            MainActivity.resumeTicket.clear();
            store.save(saved);
            return ComputerProfile.publicFields(saved,activity.allowAutoConnect());
        });
    }

    void finishScan(int result,Intent data) {
        int id=scanRequest;
        scanRequest=0;
        if (id==0 || closed.get()) return;
        if(result!=Activity.RESULT_OK) {
            reply(id,null,data==null ? null : ScanActivity.error(data));
            return;
        }
        int epoch=lifecycle;
        worker.execute(()->{
            try {
                JSONObject qr=ScanActivity.payload(data);
                checkEpoch(epoch);
                reply(id,pairComputer(physical(),store.get(),qr,epoch),null);
            } catch(IOException e) {reply(id,null,e.getMessage());}
            catch(Exception e) {reply(id,null,"配对二维码无效，或电脑没有返回有效的配对数据");}
        });
    }

    private String post(Network net,String address,JSONObject p,String path,JSONObject body) throws Exception {
        return PinnedHttps.post(url -> net.openConnection(url,Proxy.NO_PROXY),address,p.getString("fingerprint"),path,body.toString(),p.getString("token"));
    }
    void imageReady() {
        emit("window.dispatchEvent(new Event('folddesk:image-ready'))");
        if (activity.allowAutoConnect() && !sessionOpen) {
            emit("window.dispatchEvent(new Event('folddesk:image-return'))");
        }
    }
    private void imageRequest(int id, String op, String args) {
        if (!activity.active()) { reply(id,null,"请先回到 Fold Desk"); return; }
        final PhoneImage images=activity.phoneImage;
        try {
            if ("imageChoose".equals(op) || "imageVideo".equals(op)) {
                images.pick(activity,"imageVideo".equals(op));
                reply(id,new JSONObject(),null);
                return;
            }
            if ("imageClear".equals(op)) {
                images.clear(); reply(id,new JSONObject(),null); return;
            }
            if ("imageClip".equals(op)) images.clipboard(activity);
            final int epoch=lifecycle;
            final String addr=sessionEndpoint;
            final int turn=imageTurn.get();
            final Object selection=images.selection();
            images.execute(() -> {
                try {
                    checkEpoch(epoch);
                    if ("imageStatus".equals(op) || "imageClip".equals(op)) {
                        reply(id,images.preview(activity,selection),null);
                        return;
                    }
                    boolean block="imagePack".equals(op)||"imageBlock".equals(op)||"imageFree".equals(op);
                    if (!sessionOpen || paused || (!block && !"imageSend".equals(op) && !"imageSendVideo".equals(op)))
                        throw new IOException("请先回到已连接的电脑画面");
                    if(block && turbo!=null)throw new IOException("图片传输方式已变化，请重新发送");
                    if(!block && (addr==null || discovery!=null))
                        throw new IOException("imageSendVideo".equals(op)?"当前连接不支持视频，请切换到局域网直连":"请升级电脑端以支持当前连接传图");
                    Network net=physical();
                    final long[] lastCheck={0};
                    PinnedHttps.ImageGuard guard=()->{
                        checkEpoch(epoch);
                        long now=SystemClock.elapsedRealtime();
                        if (paused || turn!=imageTurn.get() || !sessionOpen || addr!=sessionEndpoint || !net.equals(liveNetwork) || images.selection()!=selection)
                            throw new IOException("会话或选择已变化，本次传输已停止");
                        if (now-lastCheck[0]>=150) {
                            if (!net.equals(physical())) throw new IOException("手机网络已变化，请重新发送");
                            lastCheck[0]=now;
                        }
                    };
                    if(block){
                        reply(id,images.block(op,selection,new JSONObject(args),guard),null);
                        return;
                    }
                    if ("imageSendVideo".equals(op)) {
                        JSONObject meta=new JSONObject(args);
                        String key=meta.getString("id");
                        JSONObject saved=images.video(activity,selection,meta,store.get(),addr,
                            url->net.openConnection(url,Proxy.NO_PROXY),guard,
                            pct->emit("window.foldDeskUpload && window.foldDeskUpload("+JSONObject.quote(key)+","+pct+")"));
                        reply(id,saved,null);return;
                    }
                    JSONObject data=images.send(selection,new JSONObject(args),store.get(),addr,
                        url->net.openConnection(url,Proxy.NO_PROXY),guard);
                    reply(id,data,null);
                } catch (IOException error) {
                    String message=PhoneImage.safeMessage(error);
                    if("imageSendVideo".equals(op) && message.contains("传图"))message="视频未确认，请查看电脑后重试";
                    reply(id,null,message);
                }
                catch (Exception | OutOfMemoryError error) {reply(id,null,"处理失败，请重新选择本地图片或视频");}
            });
        } catch(Exception e) {reply(id,null,e instanceof IOException?PhoneImage.safeMessage((IOException)e):"无法打开系统图片选择器");}
    }

    private void recordingRequest(int id,String op,String args){
        try{
            JSONObject msg=new JSONObject(args);
            DesktopRecording cur=recording;
            if("recStart".equals(op)){
                NativeStreamClient owner=turbo;
                if(cur!=null){reply(id,null,"上一段录制还未结束，请稍后再试");return;}
                if(!sessionOpen || !activity.active() || (owner!=null)!=msg.getBoolean("mp4"))
                    throw new IOException();
                DesktopRecording sink=new DesktopRecording(activity,owner,(key,state,detail)->{
                    activity.runOnUiThread(()->{
                        if(recording==null || !recording.id.equals(key))return;
                        if(!"recording".equals(state)){
                            if(turbo!=null && turbo.recording==recording)turbo.recording=null;
                            recording=null;
                            try{
                                lastRecordingResult=new JSONObject().put("id",key).put("state",state).put("message",detail);
                            }catch(org.json.JSONException ignored){lastRecordingResult=null;}
                        }
                        emit("window.foldDeskRecordState && window.foldDeskRecordState("+JSONObject.quote(key)+","+
                            JSONObject.quote(state)+","+JSONObject.quote(detail)+")");
                    });
                });
                recording=sink;
                reply(id,new JSONObject().put("id",sink.id),null);
                sink.begin();
                if(owner!=null)owner.recording=sink;
                if(!sessionOpen||owner!=turbo)sink.finish("连接已变化");
                return;
            }
            String key=msg.optString("id");
            if(("recStatus".equals(op)||"recStop".equals(op)) && lastRecordingResult!=null &&
                    key.equals(lastRecordingResult.optString("id"))){
                reply(id,lastRecordingResult,null);
                return;
            }
            if(cur==null || !cur.id.equals(key))throw new IOException();
            if("recStatus".equals(op)){
                reply(id,new JSONObject().put("id",key).put("state",cur.isClosing()?"saving":"active"),null);
                return;
            }
            if("recStop".equals(op)){
                cur.finish("");
            }else if("recChunk".equals(op)&&activity.active()&&sessionOpen&&cur.matches(null)&&turbo==null){
                if(!cur.append(msg.getLong("seq"),android.util.Base64.decode(msg.getString("data"),android.util.Base64.NO_WRAP)))
                    throw new IOException();
            }else throw new IOException();
            reply(id,new JSONObject(),null);
        }catch(Exception ex){reply(id,null,"录像状态已变化，请确认电脑已连接");}
    }
    private String screenMode(){
        String mode=activity.getSharedPreferences("screen",Context.MODE_PRIVATE).getString("mode","1080");
        return checkedMode(mode);
    }
    private String requestedDesktop(){
        String pref=screenMode();
        if(!"fit".equals(pref))return pref;
        android.util.DisplayMetrics size=activity.getResources().getDisplayMetrics();
        double shape=(double)size.widthPixels/Math.max(1,size.heightPixels);
        if(shape>2.02)return "wide";
        if(shape>1.44)return "1080";
        if(shape>1.18)return "tablet";
        if(shape>=1.0)return "innerWide";
        if(shape>.84)return "inner";
        if(shape>.69)return "tabletTall";
        if(shape>.49)return "portrait";
        return "outer";
    }
    private String checkedMode(String mode){
        return mode!=null && mode.matches("off|1080|1440|2160|fit")?mode:"1080";
    }

    private void closeSession() {
        imageTurn.incrementAndGet();
        activity.phoneImage.dropPacked();
        inbox.cancel();
        DesktopRecording sink=recording;
        if(sink!=null)sink.finish("连接结束");
        String id=session, address=sessionEndpoint, peer=sessionPeer;
        DiscoveryClient publicClient=discovery;
        NativeStreamClient activeTurbo=turbo;
        Network bound=liveNetwork;liveNetwork=null;turboGeneration++;
        discovery=null; turbo=null;
        standbySeconds=0;
        directEditor=0;
        session=null; sessionEndpoint=null; sessionOpen=false; sessionPeer=""; keyboardWanted=false; guarded=false;
        activity.setWebViewTransparent(web,false);
        if (activeTurbo != null) {
            activeTurbo.close();
        }
        if(publicClient!=null) {
            publicClient.close(); // The encrypted WebRTC data channel handles normal session teardown.
        } else if (id!=null && address!=null && bound!=null && !peer.isEmpty()) {
            CLOSES.execute(()->{
                try{
                    JSONObject paired=store.get();
                    if(peer.equals(paired.optString("fingerprint")) && bound.equals(physical()))
                        post(bound,address,paired,"/close",new JSONObject().put("id",id));
                }catch(Exception ignored){ /* A disconnected peer also expires on its own deadline. */ }
            });
        }
    }
    void reply(int id,JSONObject data,String error) { reply(id,data,error,""); }
    private void reply(int id,JSONObject data,String error,String code) {
        String message=error == null ? "null" : JSONObject.quote(error);
        emit("window.foldDeskNativeReply && window.foldDeskNativeReply("+id+","+(data==null?"null":data.toString())+","+message+","+JSONObject.quote(code)+")");
    }
    private void emitTurbo(int owner,int epoch,String js) {
        activity.runOnUiThread(()->{
            if(owner==turboGeneration && epoch==lifecycle && !paused)emit(js);
        });
    }
    private void emit(String js) {
        activity.runOnUiThread(() -> { if(!closed.get() && activity.sourceAllowed(web)) web.evaluateJavascript(js.replace("\u2028","\\u2028").replace("\u2029","\\u2029"),null); });
    }
    void finishMicPermission(boolean ok) {
        int id=micRequest; micRequest=0;
        if (id==0) return;
        if (ok && sessionOpen) {micGrantUntil=SystemClock.elapsedRealtime()+15000; reply(id,new JSONObject(),null);}
        else reply(id,null,"麦克风权限未获允许，可在系统应用权限中打开");
    }
    boolean takeMicGrant() {
        boolean ok=micGrantUntil>SystemClock.elapsedRealtime() && sessionOpen;
        micGrantUntil=0; return ok;
    }
    private void abort(String message) {
        if (closed.get()) return;
        lifecycle++; preparingAttempt=0; micGrantUntil=0; keyboardWanted=false; finishMicPermission(false);
        cancelDial();
        DiscoveryClient pending=discovery;
        if(pending!=null && !sessionOpen)pending.close();
        emit("window.foldDeskNativeStop && window.foldDeskNativeStop("+JSONObject.quote(message)+","+paused+")");
        worker.execute(this::closeSession);
    }
    boolean hasLiveAudio(){
        NativeStreamClient owner=turbo;
        return sessionOpen && (owner==null || owner.sounds.active());
    }
    void stopSound(){ NativeStreamClient owner=turbo;if(owner!=null)owner.sounds.close(); }
    boolean retaining(){return standbyWindow.active();}
    private void cancelStandby() {
        standbyTimer.removeCallbacks(endStandby);
        standbyTimer.removeCallbacks(verifyStandby);
        standbyWindow.clear();
    }
    private void expireStandby(){
        if(!paused || closed.get() || !retaining())return;
        cancelStandby();
        stopSound();
        abort("后台保持已结束，返回时将重新直连");
        activity.discardStandby(this);
    }
    void foreground() {
        if(closed.get())return;
        boolean resume=paused;
        long now=SystemClock.elapsedRealtime();
        NativeStreamClient owner=turbo;
        boolean reuse=resume && sessionOpen && standbyWindow.within(now) &&
                (owner==null || owner.standbyAlive(now));
        boolean expired=retaining() && !reuse;
        cancelStandby();
        if(expired)abort("后台连接已结束，正在重新直连");
        paused=false;
        if(reuse && owner!=null)owner.standby(false);
        emit("window.foldDeskForeground && window.foldDeskForeground("+resume+","+activity.allowAutoConnect()+","+reuse+")");
    }
    void background() {
        if(paused || closed.get())return;
        paused=true;
        imageTurn.incrementAndGet();
        activity.phoneImage.dropPacked();
        if(sessionOpen && activity.allowAutoConnect())
            MainActivity.resumeTicket.pause(sessionPeer,SystemClock.elapsedRealtime(),standbySeconds);
        DesktopRecording sink=recording;
        if(sink!=null)sink.finish("已离开应用");
        int seconds=standbySeconds;
        if(seconds>0 && sessionOpen && micRequest==0 && activity.allowAutoConnect() &&
                activity.sourceAllowed(web) && !activity.isFinishing() && !activity.isDestroyed()){
            micGrantUntil=0;
            keyboardWanted=false;
            inbox.cancel();
            NativeStreamClient owner=turbo;
            if(owner!=null)owner.standby(true);
            long turn=standbyWindow.begin(SystemClock.elapsedRealtime(),seconds);
            standbyTimer.postDelayed(endStandby,seconds*1000L);
            standbyTimer.postDelayed(verifyStandby,1100);
            try {
                web.evaluateJavascript("!!(window.foldDeskStandby && window.foldDeskStandby("+seconds+"))", result->{
                    if(!paused || closed.get() || !standbyWindow.matches(turn))return;
                    if("true".equals(result))standbyWindow.confirm(turn);
                    else expireStandby();
                });
            } catch(RuntimeException error) {expireStandby();}
            return;
        }
        stopSound();
        abort("已切到后台，麦克风和远控已关闭");
    }
    void finishNoticePermission(boolean granted) { noticeBridge.onPermissionResult(granted); }
    boolean awaitingNoticePrompt() { return noticeBridge.awaitingPermissionDialog(); }
    void dispose() {
        if(!closed.compareAndSet(false,true)) return;
        cancelStandby();
        stopSound();
        lifecycle++; preparingAttempt=0; micGrantUntil=0;
        cancelDial();
        DiscoveryClient pending=discovery;
        if(pending!=null && !sessionOpen)pending.close();
        web.removeCallbacks(routeCheck);
        try {connectivity.unregisterNetworkCallback(routeWatch);} catch(RuntimeException ignored) { }
        try {connectivity.unregisterNetworkCallback(vpnWatch);} catch(RuntimeException ignored) { }
        worker.execute(this::closeSession); worker.shutdown();
    }
}

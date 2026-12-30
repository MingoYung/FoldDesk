package cn.folddesk.live;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.IOException;

public final class MainActivity extends Activity {
    // The request interceptor serves only this in-package main document.
    private static final String BASE = "https://appassets.androidplatform.net/index.html?live";
    private static final int BG = StartupTokens.BG_VOID;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final StartupStateMachine startup = new StartupStateMachine();
    private FrameLayout root;
    private LiveViewport viewport;
    private Boolean keyboardShown;
    private int keyboardBottom;
    private NativeVideoView nativeVideo;
    private StartupAccessibilityShield accessibilityShield;
    private StartupOverlayView startupOverlay;
    private WebView web;
    private LiveBridge bridge;
    private volatile String displayForm="";
    String screenForm(){return displayForm;}
    private void updateDisplayForm() {
        android.graphics.Point size=new android.graphics.Point();
        if (android.os.Build.VERSION.SDK_INT>=30) {
            android.graphics.Rect b=getWindowManager().getMaximumWindowMetrics().getBounds();
            size.set(b.width(),b.height());
        } else getWindowManager().getDefaultDisplay().getRealSize(size);
        final int min=Math.min(size.x,size.y),max=Math.max(size.x,size.y);
        if(min<=0)return;
        String next=DisplayForm.choose(min,max,getResources().getDisplayMetrics().density);
        if(!next.equals(displayForm)){
            displayForm=next;
            if(web!=null)web.evaluateJavascript("window.dispatchEvent(new Event('folddesk:display'))",null);
        }
    }
    private final Runnable settleDisplay=this::updateDisplayForm;
    private void checkDisplay() {
        if(root==null)return;
        root.removeCallbacks(settleDisplay);
        root.postDelayed(settleDisplay,220);
    }
    final PhoneImage phoneImage = new PhoneImage();
    private boolean foreground;
    private boolean permissionDialog;
    private Boolean pendingMicResult;
    private boolean scanning;
    private boolean scanResultWaiting;
    private int scanResultCode;
    private Intent scanResultData;
    private volatile boolean allowAutoConnect=true;
    // A recreated Activity can retire its own previous session while this
    // process is alive. The ticket is never stored in preferences or on disk.
    static final ResumeTicket resumeTicket=new ResumeTicket();
    boolean returnToNotices;
    private boolean software;
    private Runnable launchTask;
    private Runnable slowWaitTask;
    private Runnable timeoutTask;
    private Runnable backControlsTask;
    private String cachedWebViewVersion;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setBackgroundDrawable(new ColorDrawable(BG));
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        root = new FrameLayout(this);
        root.setBackgroundColor(BG);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                int bars = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout();
                Insets safe = insets.getInsets(bars | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                boolean visible = insets.isVisible(WindowInsets.Type.ime());
                int bottom = visible ? Math.max(0, safe.bottom - insets.getInsets(bars).bottom) : 0;
                if (keyboardShown == null || keyboardShown != visible || keyboardBottom != bottom) {
                    keyboardShown = visible;
                    keyboardBottom = bottom;
                    publishKeyboardVisibility();
                }
                return WindowInsets.CONSUMED;
            });
        }
        viewport = new LiveViewport(this);
        viewport.setBackgroundColor(BG);
        nativeVideo = new NativeVideoView(this);
        viewport.addView(nativeVideo, new FrameLayout.LayoutParams(-1, -1));
        root.addView(viewport, new FrameLayout.LayoutParams(-1, -1));
        accessibilityShield = new StartupAccessibilityShield(viewport, root);
        startupOverlay = new StartupOverlayView(this, new StartupOverlayView.Callbacks() {
            @Override public void onContinue() { dismissStartupOverlay(false); }
            @Override public void onReload() { startDesk(software); }
            @Override public void onSwitchDisplayMode() { startDesk(!software); }
            @Override public void onExit() { finish(); }
        });
        root.addView(startupOverlay, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        updateDisplayForm();
        viewport.restoreDirection();
        startDesk(getPreferences(Context.MODE_PRIVATE).getBoolean("software", false));
    }

    @Override public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        checkDisplay();
        // Keep the same connection, decoder and input target across a window turn.
        if (root != null) root.requestApplyInsets();
    }

    private void publishKeyboardVisibility() {
        if (keyboardShown == null || !sourceAllowed(web)) return;
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('folddesk:system-ime',{detail:{visible:"
                + keyboardShown + ",bottomPixels:" + keyboardBottom + "}}))", null);
    }

    private void startDesk(boolean compatibleMode) {
        if (isFinishing() || isDestroyed()) return;
        disposeWebView();
        software = compatibleMode;
        getPreferences(Context.MODE_PRIVATE).edit().putBoolean("software", software).apply();
        final long generation = startup.beginLaunch(software);
        renderStartupOverlay();
        scheduleSlowWait(generation);
        // Paint the native Fold Desk cold-start screen before initializing the WebView provider.
        Runnable createWebView = () -> {
            if (!startup.isLaunchCurrent(generation) || isFinishing() || isDestroyed()) return;
            launchTask = null;
            try {
                WebView current = new WebView(this) {
                    @Override public InputConnection onCreateInputConnection(EditorInfo info) {
                        InputConnection connection = super.onCreateInputConnection(info);
                        // Leave the remote desktop visible even on a short landscape cover screen.
                        if (connection != null) {
                            info.imeOptions |= EditorInfo.IME_FLAG_NO_FULLSCREEN;
                            if (bridge!=null) bridge.configureEditor(info);
                        }
                        return connection;
                    }
                };
                web = current;
                if (software) current.setLayerType(View.LAYER_TYPE_SOFTWARE, null);
                // AwLayoutSizer treats WRAP_CONTENT as a zero-height *HTML* layout viewport,
                // even when the parent measures the native WebView at the full size.
                viewport.addView(current, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                if (accessibilityShield != null) accessibilityShield.attachWebView(current);
                current.setBackgroundColor(BG);
                WebSettings options = current.getSettings();
                options.setJavaScriptEnabled(true);
                options.setDomStorageEnabled(true);
                options.setAllowFileAccess(false);
                options.setAllowContentAccess(false);
                options.setBlockNetworkLoads(false);
                options.setMediaPlaybackRequiresUserGesture(false);
                options.setGeolocationEnabled(false);
                options.setSaveFormData(false);
                options.setAllowFileAccessFromFileURLs(false);
                options.setAllowUniversalAccessFromFileURLs(false);
                if (Build.VERSION.SDK_INT >= 26) current.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
                bridge = new LiveBridge(this, current, nativeVideo);
                current.addJavascriptInterface(bridge, "FoldDeskNative");
                options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                options.setUseWideViewPort(true);
                // Two-finger gestures belong to the desktop viewport, never the control surface.
                options.setSupportZoom(false);
                options.setBuiltInZoomControls(false);
                current.setWebViewClient(new LocalClient(generation));
                current.setWebChromeClient(new WebChromeClient() {
                    @Override public void onPermissionRequest(android.webkit.PermissionRequest request) {
                        if (sourceAllowed(current) && foreground && bridge != null && bridge.takeMicGrant()
                                && "https://appassets.androidplatform.net".equals(request.getOrigin().toString().replaceAll("/$", ""))
                                && java.util.Arrays.equals(request.getResources(), new String[]{android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE})
                                && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                            request.grant(new String[]{android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                        } else request.deny();
                    }
                    @Override public void onReceivedTitle(WebView source, String title) {
                        if (source != web || !startup.isLaunchCurrent(generation) || title == null) return;
                        if (title.equals("Fold Desk/4/error/script")) {
                            failed(generation, StartupStateMachine.REASON_SCRIPT);
                        } else if (title.equals("Fold Desk/4/error/layout")) {
                            failed(generation, StartupStateMachine.REASON_LAYOUT);
                        } else if (title.equals("Fold Desk/4/ready/portrait") || title.equals("Fold Desk/4/ready/landscape")) {
                            viewport.setDirection(title.endsWith("/portrait") ? "portrait" : "landscape");
                            if (startup.onPageReady(generation)) {
                                publishKeyboardVisibility();
                                renderStartupOverlay();
                                current.postVisualStateCallback(generation, new WebView.VisualStateCallback() {
                                    @Override public void onComplete(long requestId) {
                                        if (requestId != generation || current != web || isFinishing() || isDestroyed()) return;
                                        if (startup.onFirstFrameCommitted(generation)) {
                                            cancelStartupTimers();
                                            startupOverlay.dismiss(true, MainActivity.this::syncWorkbenchShield);
                                        }
                                    }
                                });
                            }
                        }
                    }
                });
                timeoutTask = () -> {
                    if (web != current || !startup.isLaunchCurrent(generation)) return;
                    timeoutTask = null;
                    if (startup.onTimeoutTimer(generation)) {
                        cancelStartupTimers();
                        renderStartupOverlay();
                    }
                };
                ui.postDelayed(timeoutTask, StartupTokens.LAUNCH_TIMEOUT_MS);
                current.loadUrl(BASE);
            } catch (RuntimeException | LinkageError error) {
                disposeWebView();
                failed(generation, StartupStateMachine.REASON_INIT);
            }
        };
        launchTask = createWebView;
        root.post(createWebView);
    }

    private final class LocalClient extends WebViewClient {
        private final long generation;

        LocalClient(long generation) {
            this.generation = generation;
        }

        @Override public android.webkit.WebResourceResponse shouldInterceptRequest(WebView source, WebResourceRequest request) {
            if (request.isForMainFrame() && "GET".equals(request.getMethod()) && BASE.equals(request.getUrl().toString())) {
                try {
                    java.util.Map<String,String> headers=new java.util.HashMap<>();
                    headers.put("Cache-Control","no-store");
                    headers.put("X-Content-Type-Options","nosniff");
                    return new android.webkit.WebResourceResponse("text/html","UTF-8",200,"OK",headers,getAssets().open("live.html"));
                } catch(IOException missing) {
                    return new android.webkit.WebResourceResponse("text/plain","UTF-8",404,"Not Found",null,null);
                }
            }
            return new android.webkit.WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null, null);
        }
        @Override public boolean shouldOverrideUrlLoading(WebView source, WebResourceRequest request) {
            // All content is in the initial document. No in-app or external navigation is necessary.
            return true;
        }
        @Override public boolean onRenderProcessGone(WebView source, RenderProcessGoneDetail detail) {
            if (source == web && startup.isLaunchCurrent(generation)) {
                disposeWebView();
                failed(generation, StartupStateMachine.REASON_RENDER_GONE);
            }
            return true;
        }
    }

    boolean sourceAllowed(WebView source) {
        return source != null && source == web && BASE.equals(source.getUrl()) && !isFinishing() && !isDestroyed();
    }

    void setWebViewTransparent(WebView owner,boolean transparent) {
        ui.post(() -> {
            WebView current = web;
            if (current != null && current==owner && !isFinishing() && !isDestroyed()) {
                current.setBackgroundColor(transparent ? Color.TRANSPARENT : BG);
            }
        });
    }

    boolean active() { return foreground && sourceAllowed(web); }
    boolean allowAutoConnect() { return allowAutoConnect; }
    void setAutoConnect(boolean value) { allowAutoConnect=value; if(!value)resumeTicket.clear(); }
    boolean awaitingSystemMicPrompt() { return permissionDialog && sourceAllowed(web); }

    void openScan(boolean image) {
        scanning=true;
        try { startActivityForResult(ScanActivity.intent(this,image),92); }
        catch (RuntimeException e) { scanning=false; throw e; }
    }

    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (request==LayoutFile.PICK) {
            if (bridge!=null) bridge.layoutFile.finish(this,
                    result==RESULT_OK && data!=null ? data.getData() : null,bridge::reply);
            return;
        }
        if (request==PhoneImage.PICK || request==PhoneImage.VIDEO) {
            phoneImage.choose(result==RESULT_OK && data!=null ? data.getData() : null,request==PhoneImage.VIDEO);
            return;
        }
        if (request != 92) return;
        scanning=false;
        scanResultWaiting=true;
        scanResultCode=result;
        scanResultData=data;
        deliverScanResult();
    }

    private void deliverScanResult() {
        if (!foreground || !scanResultWaiting) return;
        scanResultWaiting=false;
        Intent data=scanResultData;
        scanResultData=null;
        if (bridge!=null) bridge.finishScan(scanResultCode,data);
    }

    void askForMic() {
        permissionDialog = true;
        requestPermissions(new String[]{android.Manifest.permission.RECORD_AUDIO}, 91);
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == NoticeBridge.REQ_POST_NOTIFICATIONS) {
            boolean granted = results.length == 1
                    && results[0] == android.content.pm.PackageManager.PERMISSION_GRANTED;
            if (bridge != null) bridge.finishNoticePermission(granted);
            return;
        }
        if (code != 91) return;
        permissionDialog = false;
        pendingMicResult = results.length == 1 && results[0] == android.content.pm.PackageManager.PERMISSION_GRANTED;
        deliverMicResult();
    }

    private void deliverMicResult() {
        if (foreground && pendingMicResult != null) {
            if (bridge != null) bridge.finishMicPermission(pendingMicResult);
            pendingMicResult = null;
        }
    }

    @Override protected void onResume() {
        super.onResume();
        checkDisplay();
        foreground = true;
        NoticeStore.leaveBackground(this);
        NoticeService.resumeIfEnabled(this);
        SystemPush.foreground(this);
        if (bridge!=null) bridge.foreground();
        if (bridge!=null && phoneImage.pending()) bridge.imageReady();
        if (startupOverlay != null) startupOverlay.setAnimationsActive(true);
        if (web == null && startup.isReady()) startDesk(software);
        deliverMicResult();
        deliverScanResult();
    }

    @Override protected void onPause() {
        foreground = false;
        phoneImage.clear();
        if (startupOverlay != null) startupOverlay.setAnimationsActive(false);
        if (!permissionDialog && !scanning && bridge != null) {
            // The notification consent dialog must never extend an active audio capture.
            if(!bridge.awaitingNoticePrompt() || bridge.hasLiveAudio())bridge.background();
        }
        super.onPause();
    }

    @Override protected void onStop() {
        // Only an idle, unconnected workbench may launch the private scanner activity.
        if (bridge != null && !scanning) {
            // Even if consent is pending, leaving the app must always end the desktop stream.
            bridge.background();
            // Only a negotiated standby can retain the owner. A native watchdog
            // disposes it if the renderer never confirms local microphone cleanup.
            if (bridge!=null && !bridge.retaining() && startup.isReady() && !permissionDialog && !bridge.awaitingNoticePrompt()
                    && !bridge.layoutFile.picking()) disposeWebView();
        }
        if (!isChangingConfigurations()) NoticeStore.enterBackground(this);
        super.onStop();
    }

    void discardStandby(LiveBridge owner) {
        if(!foreground && owner==bridge && startup.isReady() && !scanning && !permissionDialog
                && !owner.awaitingNoticePrompt() && !owner.layoutFile.picking())disposeWebView();
    }

    private void scheduleSlowWait(long generation) {
        slowWaitTask = () -> {
            if (isFinishing() || isDestroyed() || !startup.isLaunchCurrent(generation)) return;
            slowWaitTask = null;
            if (startup.onSlowWaitTimer(generation)) {
                renderStartupOverlay();
            }
        };
        ui.postDelayed(slowWaitTask, StartupTokens.SLOW_WAIT_DELAY_MS);
    }

    private void cancelStartupTimers() {
        if (launchTask != null) {
            if (root != null) root.removeCallbacks(launchTask);
            launchTask = null;
        }
        if (slowWaitTask != null) {
            ui.removeCallbacks(slowWaitTask);
            slowWaitTask = null;
        }
        if (timeoutTask != null) {
            ui.removeCallbacks(timeoutTask);
            timeoutTask = null;
        }
        cancelBackControlsTimer();
    }

    private void cancelBackControlsTimer() {
        if (backControlsTask != null) {
            ui.removeCallbacks(backControlsTask);
            backControlsTask = null;
        }
    }

    private void failed(long generation, String reason) {
        if (!startup.onLaunchFailed(generation, reason)) return;
        cancelStartupTimers();
        renderStartupOverlay();
    }

    private void renderStartupOverlay() {
        if (startupOverlay == null || isFinishing() || isDestroyed()) return;
        StartupStateMachine.Snapshot snapshot = startup.snapshot();
        if (snapshot.overlayVisible) {
            if (accessibilityShield != null) accessibilityShield.engage();
            startupOverlay.render(snapshot, webViewVersion());
        } else {
            startupOverlay.dismiss(false, this::syncWorkbenchShield);
        }
    }

    private void dismissStartupOverlay(boolean animated) {
        cancelBackControlsTimer();
        if (startup.dismissControlPanel() && startupOverlay != null) {
            startupOverlay.dismiss(animated, this::syncWorkbenchShield);
        }
    }

    private void syncWorkbenchShield() {
        if (accessibilityShield == null || isFinishing() || isDestroyed()) return;
        boolean covering = startup.isOverlayVisible()
                || (startupOverlay != null && startupOverlay.isCoveringWorkbench());
        if (covering) {
            accessibilityShield.engage();
        } else {
            accessibilityShield.release();
        }
    }

    private String webViewVersion() {
        if (cachedWebViewVersion != null) return cachedWebViewVersion;
        try {
            PackageInfo info = WebView.getCurrentWebViewPackage();
            if (info != null && info.versionName != null && !info.versionName.trim().isEmpty()) {
                cachedWebViewVersion = info.versionName.trim();
                return cachedWebViewVersion;
            }
        } catch (RuntimeException | LinkageError unavailable) { /* Provider is optional on some devices. */ }
        cachedWebViewVersion = "系统未提供版本";
        return cachedWebViewVersion;
    }

    @Override public void onBackPressed() {
        StartupStateMachine.BackDecision decision = startup.handleBackPress();
        if (decision == StartupStateMachine.BackDecision.DISMISS_TO_WORKBENCH) {
            cancelBackControlsTimer();
            if (startupOverlay != null) startupOverlay.dismiss(false, this::syncWorkbenchShield);
            else syncWorkbenchShield();
            return;
        }
        if (decision == StartupStateMachine.BackDecision.FINISH_ACTIVITY) {
            finish();
            return;
        }
        WebView target = web;
        final long launchGen = startup.currentLaunchGeneration();
        if (target == null) {
            if (startup.openControlPanelDirect(launchGen)) renderStartupOverlay();
            return;
        }
        cancelBackControlsTimer();
        final long backGen = startup.beginBackProbe();
        if (backGen == 0L) return;
        // Recover even when an OEM renderer is unresponsive after reporting a successful paint.
        final Runnable controls = () -> {
            if (isFinishing() || isDestroyed()) return;
            if (startup.onBackProbeFallback(launchGen, backGen)) {
                backControlsTask = null;
                renderStartupOverlay();
            }
        };
        backControlsTask = controls;
        ui.postDelayed(controls, StartupTokens.BACK_DISMISS_TIMEOUT_MS);
        target.evaluateJavascript("!!(window.foldDeskDismissDialog && window.foldDeskDismissDialog())", result -> {
            ui.removeCallbacks(controls);
            if (backControlsTask == controls) backControlsTask = null;
            if (isFinishing() || isDestroyed() || target != web) return;
            if (startup.onBackProbeResult(launchGen, backGen, "true".equals(result))) {
                renderStartupOverlay();
            }
        });
    }

    private void disposeWebView() {
        cancelStartupTimers();
        if (accessibilityShield != null) accessibilityShield.detachWebView();
        WebView previous = web;
        if (bridge != null) { bridge.dispose(); bridge = null; }
        web = null;
        if (previous == null) return;
        viewport.removeView(previous);
        previous.removeJavascriptInterface("FoldDeskNative");
        previous.destroy();
    }

    @Override protected void onDestroy() {
        phoneImage.dispose();
        startup.dispose();
        cancelStartupTimers();
        if (startupOverlay != null) startupOverlay.dispose();
        if (accessibilityShield != null) accessibilityShield.dispose();
        ui.removeCallbacksAndMessages(null);
        disposeWebView();
        if (nativeVideo != null) nativeVideo.dispose();
        super.onDestroy();
    }
}

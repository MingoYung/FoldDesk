package cn.folddesk.live;

/**
 * Deterministic, pure-Java state machine governing Fold Desk's native cold-start,
 * prolonged wait, first-frame handoff, failure recovery, and back-button control panel.
 *
 * Every delayed callback (WebView creation post, slow-wait escalation, 10s timeout,
 * postVisualStateCallback, and back-button JS probe) is guarded by monotonic generation
 * tokens so retries, resumes, or activity destruction can never crosstalk.
 */
final class StartupStateMachine {
    static final String REASON_SCRIPT = "当前网页组件未能运行直连界面。";
    static final String REASON_LAYOUT = "画面尺寸过小，请展开窗口后重试。";
    static final String REASON_TIMEOUT = "直连页面未能完成首次绘制。";
    static final String REASON_INIT = "系统网页组件暂时无法启动。";
    static final String REASON_RENDER_GONE = "系统网页组件停止了绘制。";

    enum Phase {
        IDLE,
        PREPARING,
        RENDERING,
        SLOW_WAIT,
        READY,
        FAILED,
        CONTROL_PANEL,
        DISPOSED
    }

    enum Tone {
        SAPPHIRE,
        CHAMPAGNE,
        ROSE,
        NEUTRAL
    }

    enum BackDecision {
        DISMISS_TO_WORKBENCH,
        FINISH_ACTIVITY,
        PROBE_WEBVIEW
    }

    static final class Snapshot {
        final Phase phase;
        final Tone tone;
        final long launchGeneration;
        final boolean softwareMode;
        final boolean pageReady;
        final boolean ready;
        final boolean overlayVisible;
        final boolean scrimOverlay;
        final boolean animateHinge;
        final String badgeText;
        final String modeLabel;
        final String headline;
        final String description;
        final String reassurance;
        final String switchModeActionLabel;
        final boolean showDiagnostics;
        final boolean showActions;
        final boolean showContinueAction;
        final boolean showExitAction;

        Snapshot(
                Phase phase,
                Tone tone,
                long launchGeneration,
                boolean softwareMode,
                boolean pageReady,
                boolean ready,
                boolean overlayVisible,
                boolean scrimOverlay,
                boolean animateHinge,
                String badgeText,
                String modeLabel,
                String headline,
                String description,
                String reassurance,
                String switchModeActionLabel,
                boolean showDiagnostics,
                boolean showActions,
                boolean showContinueAction,
                boolean showExitAction) {
            this.phase = phase;
            this.tone = tone;
            this.launchGeneration = launchGeneration;
            this.softwareMode = softwareMode;
            this.pageReady = pageReady;
            this.ready = ready;
            this.overlayVisible = overlayVisible;
            this.scrimOverlay = scrimOverlay;
            this.animateHinge = animateHinge;
            this.badgeText = badgeText;
            this.modeLabel = modeLabel;
            this.headline = headline;
            this.description = description;
            this.reassurance = reassurance;
            this.switchModeActionLabel = switchModeActionLabel;
            this.showDiagnostics = showDiagnostics;
            this.showActions = showActions;
            this.showContinueAction = showContinueAction;
            this.showExitAction = showExitAction;
        }
    }

    private Phase phase = Phase.IDLE;
    private long launchGeneration;
    private long backGeneration;
    private boolean softwareMode;
    private boolean pageReady;
    private boolean waitingForPaint;
    private boolean ready;
    private boolean overlayVisible;
    private String failureReason = "";

    long beginLaunch(boolean compatibleMode) {
        if (phase == Phase.DISPOSED) return launchGeneration;
        launchGeneration++;
        backGeneration++;
        softwareMode = compatibleMode;
        pageReady = false;
        waitingForPaint = false;
        ready = false;
        failureReason = "";
        phase = Phase.PREPARING;
        overlayVisible = true;
        return launchGeneration;
    }

    boolean isLaunchCurrent(long generation) {
        return phase != Phase.DISPOSED && generation > 0 && generation == launchGeneration;
    }

    long currentLaunchGeneration() {
        return launchGeneration;
    }

    boolean isSoftwareMode() {
        return softwareMode;
    }

    boolean isReady() {
        return ready && phase != Phase.DISPOSED;
    }

    boolean isWaitingForPaint() {
        return waitingForPaint && phase != Phase.DISPOSED;
    }

    boolean isOverlayVisible() {
        return overlayVisible && phase != Phase.DISPOSED;
    }

    Phase phase() {
        return phase;
    }

    /**
     * Marks that the local workbench HTML reported a non-collapsed ready layout.
     * Returns true iff the caller should register postVisualStateCallback for this generation.
     */
    boolean onPageReady(long generation) {
        if (!isLaunchCurrent(generation) || ready || waitingForPaint) return false;
        if (phase != Phase.PREPARING && phase != Phase.SLOW_WAIT) return false;
        pageReady = true;
        waitingForPaint = true;
        if (phase == Phase.PREPARING) {
            phase = Phase.RENDERING;
        }
        return true;
    }

    /**
     * Marks that Android WebView committed the first real visual frame via postVisualStateCallback.
     */
    boolean onFirstFrameCommitted(long generation) {
        if (!isLaunchCurrent(generation) || !waitingForPaint || ready) return false;
        if (phase != Phase.RENDERING && phase != Phase.SLOW_WAIT) return false;
        waitingForPaint = false;
        ready = true;
        phase = Phase.READY;
        overlayVisible = false;
        return true;
    }

    /**
     * Escalates an ongoing cold start into the honest prolonged-wait ("久候") state without
     * canceling the active WebView load.
     */
    boolean onSlowWaitTimer(long generation) {
        if (!isLaunchCurrent(generation) || ready) return false;
        if (phase != Phase.PREPARING && phase != Phase.RENDERING) return false;
        phase = Phase.SLOW_WAIT;
        overlayVisible = true;
        return true;
    }

    /**
     * Handles the hard first-paint timeout for a specific launch generation.
     */
    boolean onTimeoutTimer(long generation) {
        if (!isLaunchCurrent(generation) || ready) return false;
        if (phase != Phase.PREPARING && phase != Phase.RENDERING && phase != Phase.SLOW_WAIT) return false;
        return onLaunchFailed(generation, REASON_TIMEOUT);
    }

    /**
     * Transitions the current generation into recoverable failure (before or after first frame,
     * e.g. on script error, collapsed layout, init failure, timeout, or render process crash).
     */
    boolean onLaunchFailed(long generation, String reason) {
        if (!isLaunchCurrent(generation)) return false;
        backGeneration++;
        ready = false;
        waitingForPaint = false;
        phase = Phase.FAILED;
        overlayVisible = true;
        failureReason = (reason == null || reason.trim().isEmpty()) ? REASON_INIT : reason.trim();
        return true;
    }

    /**
     * Decides how Android's system Back button should behave right now.
     */
    BackDecision handleBackPress() {
        if (phase == Phase.DISPOSED) return BackDecision.FINISH_ACTIVITY;
        if (overlayVisible) {
            if (ready && phase == Phase.CONTROL_PANEL) {
                dismissControlPanel();
                return BackDecision.DISMISS_TO_WORKBENCH;
            }
            return BackDecision.FINISH_ACTIVITY;
        }
        if (ready && phase == Phase.READY) {
            return BackDecision.PROBE_WEBVIEW;
        }
        return BackDecision.FINISH_ACTIVITY;
    }

    /**
     * Opens a guarded back-button JS probe window. Returns 0 if not in ready live workbench state.
     */
    long beginBackProbe() {
        if (phase != Phase.READY || !ready || overlayVisible) return 0L;
        backGeneration++;
        return backGeneration;
    }

    boolean onBackProbeFallback(long launchGen, long backGen) {
        if (!isLaunchCurrent(launchGen) || backGen <= 0 || backGen != backGeneration) return false;
        if (phase != Phase.READY || !ready || overlayVisible) return false;
        backGeneration++;
        phase = Phase.CONTROL_PANEL;
        overlayVisible = true;
        return true;
    }

    boolean onBackProbeResult(long launchGen, long backGen, boolean dismissedByWeb) {
        if (!isLaunchCurrent(launchGen) || backGen <= 0 || backGen != backGeneration) return false;
        if (phase != Phase.READY || !ready || overlayVisible) return false;
        backGeneration++;
        if (dismissedByWeb) return false;
        phase = Phase.CONTROL_PANEL;
        overlayVisible = true;
        return true;
    }

    boolean openControlPanelDirect(long launchGen) {
        if (!isLaunchCurrent(launchGen) || !ready || overlayVisible) return false;
        backGeneration++;
        phase = Phase.CONTROL_PANEL;
        overlayVisible = true;
        return true;
    }

    boolean dismissControlPanel() {
        if (phase != Phase.CONTROL_PANEL || !ready) return false;
        backGeneration++;
        phase = Phase.READY;
        overlayVisible = false;
        return true;
    }

    void dispose() {
        launchGeneration++;
        backGeneration++;
        ready = false;
        pageReady = false;
        waitingForPaint = false;
        overlayVisible = false;
        phase = Phase.DISPOSED;
    }

    Snapshot snapshot() {
        String modeLabel = softwareMode ? "兼容显示" : "默认显示";
        String switchLabel = softwareMode ? "使用默认显示" : "使用兼容显示";
        switch (phase) {
            case PREPARING:
                return new Snapshot(
                        phase,
                        Tone.SAPPHIRE,
                        launchGeneration,
                        softwareMode,
                        pageReady,
                        ready,
                        overlayVisible,
                        false,
                        true,
                        "正在启动",
                        modeLabel,
                        "正在打开直连工作台",
                        "正在准备网页组件与本地按键工作台。",
                        "",
                        switchLabel,
                        false,
                        false,
                        false,
                        false);
            case RENDERING:
                return new Snapshot(
                        phase,
                        Tone.SAPPHIRE,
                        launchGeneration,
                        softwareMode,
                        pageReady,
                        ready,
                        overlayVisible,
                        false,
                        true,
                        "即将就绪",
                        modeLabel,
                        "正在完成首帧绘制",
                        "工作台已载入，正在等待首帧画面。",
                        "",
                        switchLabel,
                        false,
                        false,
                        false,
                        false);
            case SLOW_WAIT:
                String slowDesc = pageReady
                        ? "工作台已载入，首帧绘制较慢，仍在继续等待。"
                        : "网页组件初始化较慢，仍在继续等待首帧。";
                return new Snapshot(
                        phase,
                        Tone.CHAMPAGNE,
                        launchGeneration,
                        softwareMode,
                        pageReady,
                        ready,
                        overlayVisible,
                        false,
                        true,
                        "等待较久",
                        modeLabel,
                        "启动耗时较长",
                        slowDesc,
                        "已保存的按键与配对会保留，也可立即重试。",
                        switchLabel,
                        true,
                        true,
                        false,
                        false);
            case FAILED:
                return new Snapshot(
                        phase,
                        Tone.ROSE,
                        launchGeneration,
                        softwareMode,
                        pageReady,
                        ready,
                        overlayVisible,
                        false,
                        false,
                        "未能显示",
                        modeLabel,
                        "直连界面未能显示",
                        failureReason,
                        "可重试或切换显示，已保存的按键与配对会保留。",
                        switchLabel,
                        true,
                        true,
                        false,
                        true);
            case CONTROL_PANEL:
                return new Snapshot(
                        phase,
                        Tone.NEUTRAL,
                        launchGeneration,
                        softwareMode,
                        pageReady,
                        ready,
                        overlayVisible,
                        true,
                        false,
                        "显示与恢复",
                        modeLabel,
                        "直连工作台",
                        "若画面异常，可重新载入或切换显示模式。",
                        "已保存的按键与电脑配对均会保留。",
                        switchLabel,
                        true,
                        true,
                        true,
                        true);
            case READY:
            case IDLE:
            case DISPOSED:
            default:
                return new Snapshot(
                        phase,
                        Tone.NEUTRAL,
                        launchGeneration,
                        softwareMode,
                        pageReady,
                        ready,
                        false,
                        false,
                        false,
                        "",
                        modeLabel,
                        "",
                        "",
                        "",
                        switchLabel,
                        false,
                        false,
                        false,
                        false);
        }
    }
}

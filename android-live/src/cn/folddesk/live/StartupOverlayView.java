package cn.folddesk.live;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Typeface;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.PathInterpolator;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * Full-viewport responsive native startup, prolonged-wait, failure recovery, and back-panel view.
 *
 * Restructures dynamically across narrow outer screens, unfolded wide screens, landscape short
 * screens, and split-screen viewports without losing touch target discipline or Chinese legibility.
 */
final class StartupOverlayView extends FrameLayout {
    interface Callbacks {
        void onContinue();
        void onReload();
        void onSwitchDisplayMode();
        void onExit();
    }

    private final Callbacks callbacks;
    private final float density;
    private final Typeface mediumFace;
    private final Typeface boldFace;

    private final ScrollView scroller;
    private final LinearLayout stageHolder;
    private final LinearLayout contentFrame;
    private final LinearLayout brandColumn;
    private final LinearLayout brandHeaderRow;
    private final StartupEmblemView emblemView;
    private final LinearLayout brandTextStack;
    private final TextView brandTitle;
    private final TextView brandSubtitle;
    private final View splitDivider;
    private final LinearLayout detailPanel;
    private final LinearLayout badgeRow;
    private final LinearLayout statusPill;
    private final View statusDot;
    private final TextView statusBadgeText;
    private final TextView modeChipText;
    private final TextView headlineView;
    private final TextView descriptionView;
    private final TextView reassuranceView;
    private final LinearLayout diagnosticsBox;
    private final TextView diagModeValue;
    private final TextView diagWebViewValue;
    private final LinearLayout actionStack;
    private final Button continueButton;
    private final Button reloadButton;
    private final LinearLayout secondaryPairRow;
    private final Button switchModeButton;
    private final Button exitButton;

    private StartupStateMachine.Snapshot currentSnapshot;
    private StartupLayoutMetrics currentMetrics;
    private String webViewVersionText = "";
    private boolean lastScrimMode;
    private boolean hostActive = true;
    private boolean dismissing;
    private int transitionToken;
    private ObjectAnimator dotPulseAnimator;

    StartupOverlayView(Context context, Callbacks callbacks) {
        super(context);
        this.callbacks = callbacks;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        this.density = dm.density > 0f ? dm.density : 1f;
        this.mediumFace = Typeface.create("sans-serif-medium", Typeface.NORMAL);
        this.boldFace = Typeface.create("sans-serif", Typeface.BOLD);

        setClickable(true);
        setFocusable(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        setBackground(StartupSurfaceDrawables.backdrop(false));

        scroller = new ScrollView(context);
        scroller.setFillViewport(true);
        scroller.setFocusable(false);
        scroller.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        scroller.setOverScrollMode(OVER_SCROLL_IF_CONTENT_SCROLLS);
        scroller.setVerticalScrollBarEnabled(false);
        addView(scroller, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        stageHolder = new LinearLayout(context);
        stageHolder.setOrientation(LinearLayout.VERTICAL);
        stageHolder.setGravity(Gravity.CENTER);
        stageHolder.setFocusable(false);
        stageHolder.setClickable(false);
        stageHolder.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        scroller.addView(stageHolder, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        contentFrame = new LinearLayout(context);
        contentFrame.setGravity(Gravity.CENTER);
        contentFrame.setFocusable(false);
        contentFrame.setClickable(false);
        contentFrame.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams frameLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        stageHolder.addView(contentFrame, frameLp);

        // Brand identity column (left pane in split modes, top showcase in stacked modes)
        brandColumn = new LinearLayout(context);
        brandColumn.setOrientation(LinearLayout.VERTICAL);
        brandColumn.setGravity(Gravity.CENTER_HORIZONTAL);

        brandHeaderRow = new LinearLayout(context);
        brandHeaderRow.setOrientation(LinearLayout.VERTICAL);
        brandHeaderRow.setGravity(Gravity.CENTER);

        emblemView = new StartupEmblemView(context);
        brandHeaderRow.addView(emblemView, new LinearLayout.LayoutParams(dp(78), dp(78)));

        brandTextStack = new LinearLayout(context);
        brandTextStack.setOrientation(LinearLayout.VERTICAL);
        brandTextStack.setGravity(Gravity.CENTER_HORIZONTAL);

        brandTitle = new TextView(context);
        brandTitle.setText("Fold Desk");
        brandTitle.setTextColor(StartupTokens.INK_PRIMARY);
        brandTitle.setTypeface(boldFace);
        brandTitle.setLetterSpacing(-0.02f);
        brandTitle.setIncludeFontPadding(false);
        brandTextStack.addView(brandTitle, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        brandSubtitle = new TextView(context);
        brandSubtitle.setText("直连工作台");
        brandSubtitle.setTextColor(StartupTokens.INK_SECONDARY);
        brandSubtitle.setTypeface(mediumFace);
        brandSubtitle.setIncludeFontPadding(false);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        subLp.topMargin = dp(4);
        brandTextStack.addView(brandSubtitle, subLp);

        brandHeaderRow.addView(brandTextStack, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        brandColumn.addView(brandHeaderRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        contentFrame.addView(brandColumn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Vertical hairline divider shown only in split layouts
        splitDivider = new View(context);
        splitDivider.setBackgroundColor(StartupTokens.LINE_FAINT);
        splitDivider.setVisibility(GONE);
        contentFrame.addView(splitDivider, new LinearLayout.LayoutParams(Math.max(1, dp(1)), ViewGroup.LayoutParams.MATCH_PARENT));

        // Status, explanation, diagnostics, and recovery actions container
        detailPanel = new LinearLayout(context);
        detailPanel.setOrientation(LinearLayout.VERTICAL);
        contentFrame.addView(detailPanel, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        badgeRow = new LinearLayout(context);
        badgeRow.setOrientation(LinearLayout.HORIZONTAL);
        badgeRow.setGravity(Gravity.CENTER_VERTICAL);

        statusPill = new LinearLayout(context);
        statusPill.setOrientation(LinearLayout.HORIZONTAL);
        statusPill.setGravity(Gravity.CENTER_VERTICAL);
        statusPill.setPadding(dp(10), dp(5), dp(12), dp(5));

        statusDot = new View(context);
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(7), dp(7));
        dotLp.rightMargin = dp(7);
        statusPill.addView(statusDot, dotLp);

        statusBadgeText = new TextView(context);
        statusBadgeText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
        statusBadgeText.setTypeface(mediumFace);
        statusBadgeText.setIncludeFontPadding(false);
        statusPill.addView(statusBadgeText, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        badgeRow.addView(statusPill, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        modeChipText = new TextView(context);
        modeChipText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        modeChipText.setTypeface(mediumFace);
        modeChipText.setPadding(dp(10), dp(5), dp(10), dp(5));
        modeChipText.setIncludeFontPadding(false);
        modeChipText.setVisibility(GONE);
        LinearLayout.LayoutParams chipLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        chipLp.leftMargin = dp(8);
        badgeRow.addView(modeChipText, chipLp);

        detailPanel.addView(badgeRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        headlineView = new TextView(context);
        headlineView.setTextColor(StartupTokens.INK_PRIMARY);
        headlineView.setTypeface(boldFace);
        headlineView.setLineSpacing(0f, 1.24f);
        headlineView.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        LinearLayout.LayoutParams headlineLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        headlineLp.topMargin = dp(12);
        detailPanel.addView(headlineView, headlineLp);

        descriptionView = new TextView(context);
        descriptionView.setTextColor(StartupTokens.INK_SECONDARY);
        descriptionView.setLineSpacing(0f, 1.44f);
        LinearLayout.LayoutParams descLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        descLp.topMargin = dp(7);
        detailPanel.addView(descriptionView, descLp);

        reassuranceView = new TextView(context);
        reassuranceView.setTextColor(StartupTokens.INK_MUTED);
        reassuranceView.setLineSpacing(0f, 1.40f);
        reassuranceView.setVisibility(GONE);
        LinearLayout.LayoutParams reassureLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        reassureLp.topMargin = dp(6);
        detailPanel.addView(reassuranceView, reassureLp);

        // Structured factual diagnostics strip (display mode + WebView version, never middle-dot soup)
        diagnosticsBox = new LinearLayout(context);
        diagnosticsBox.setOrientation(LinearLayout.VERTICAL);
        diagnosticsBox.setBackground(StartupSurfaceDrawables.diagnosticsBox(density));
        diagnosticsBox.setPadding(dp(12), dp(10), dp(12), dp(10));
        diagnosticsBox.setVisibility(GONE);

        diagModeValue = addDiagnosticRow(context, diagnosticsBox, "显示模式", false);
        View diagSep = new View(context);
        diagSep.setBackgroundColor(StartupTokens.LINE_FAINT);
        LinearLayout.LayoutParams diagSepLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(1)));
        diagSepLp.topMargin = dp(7);
        diagSepLp.bottomMargin = dp(7);
        diagnosticsBox.addView(diagSep, diagSepLp);
        diagWebViewValue = addDiagnosticRow(context, diagnosticsBox, "网页组件", true);

        LinearLayout.LayoutParams diagLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        diagLp.topMargin = dp(14);
        detailPanel.addView(diagnosticsBox, diagLp);

        // Action deck (minimum 48dp touch targets, >= 8dp spacing, clear primary/secondary/exit hierarchy)
        actionStack = new LinearLayout(context);
        actionStack.setOrientation(LinearLayout.VERTICAL);
        actionStack.setVisibility(GONE);

        continueButton = createActionButton(context, "继续使用", StartupSurfaceDrawables.ButtonStyle.PRIMARY, () -> {
            if (!dismissing) callbacks.onContinue();
        });
        reloadButton = createActionButton(context, "重新载入", StartupSurfaceDrawables.ButtonStyle.PRIMARY, () -> {
            if (!dismissing) callbacks.onReload();
        });
        switchModeButton = createActionButton(context, "使用兼容显示", StartupSurfaceDrawables.ButtonStyle.SURFACE, () -> {
            if (!dismissing) callbacks.onSwitchDisplayMode();
        });
        exitButton = createActionButton(context, "退出直连", StartupSurfaceDrawables.ButtonStyle.EXIT, () -> {
            if (!dismissing) callbacks.onExit();
        });

        secondaryPairRow = new LinearLayout(context);
        secondaryPairRow.setOrientation(LinearLayout.VERTICAL);

        actionStack.addView(continueButton);
        actionStack.addView(reloadButton);
        actionStack.addView(secondaryPairRow);
        actionStack.addView(exitButton);

        LinearLayout.LayoutParams actionLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        actionLp.topMargin = dp(16);
        detailPanel.addView(actionStack, actionLp);

        applyLayoutMetrics(computeMetrics(getWidth(), getHeight(), false));
    }

    private TextView addDiagnosticRow(Context context, LinearLayout parent, String label, boolean monoValue) {
        LinearLayout row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);

        TextView key = new TextView(context);
        key.setText(label);
        key.setTextColor(StartupTokens.INK_MUTED);
        key.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        key.setTypeface(mediumFace);
        key.setPadding(0, 0, dp(10), 0);
        row.addView(key, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView value = new TextView(context);
        value.setTextColor(StartupTokens.INK_PRIMARY);
        value.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f);
        value.setTypeface(monoValue ? Typeface.MONOSPACE : mediumFace);
        value.setGravity(Gravity.END);
        value.setMaxLines(2);
        value.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(value, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        parent.addView(row, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return value;
    }

    private Button createActionButton(
            Context context,
            String label,
            StartupSurfaceDrawables.ButtonStyle style,
            Runnable action) {
        Button button = new Button(context);
        button.setText(label);
        button.setAllCaps(false);
        button.setStateListAnimator(null);
        button.setTypeface(style == StartupSurfaceDrawables.ButtonStyle.PRIMARY ? boldFace : mediumFace);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f);
        button.setMaxLines(2);
        button.setGravity(Gravity.CENTER);
        button.setPadding(dp(16), dp(8), dp(16), dp(8));
        button.setMinHeight(dp(StartupTokens.MIN_TOUCH_TARGET_DP));
        button.setMinimumHeight(dp(StartupTokens.MIN_TOUCH_TARGET_DP));
        button.setFocusable(true);
        applyButtonStyle(button, style);
        button.setOnClickListener(v -> action.run());
        return button;
    }

    private void applyButtonStyle(Button button, StartupSurfaceDrawables.ButtonStyle style) {
        button.setBackground(StartupSurfaceDrawables.button(density, style));
        switch (style) {
            case PRIMARY:
                button.setTextColor(StartupTokens.INK_ON_PRIMARY);
                button.setTypeface(boldFace);
                break;
            case EXIT:
                button.setTextColor(StartupTokens.BTN_EXIT_INK);
                button.setTypeface(mediumFace);
                break;
            case GHOST:
                button.setTextColor(StartupTokens.INK_SECONDARY);
                button.setTypeface(mediumFace);
                break;
            case SURFACE:
            default:
                button.setTextColor(StartupTokens.INK_PRIMARY);
                button.setTypeface(mediumFace);
                break;
        }
    }

    void render(StartupStateMachine.Snapshot snapshot, String webViewVersion) {
        if (snapshot == null) return;
        transitionToken++;
        dismissing = false;
        animate().cancel();
        animate().setListener(null);
        setAlpha(1f);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        setVisibility(VISIBLE);
        setClickable(true);
        setFocusable(false);
        setButtonsEnabled(true);

        boolean scrimDismissible = snapshot.scrimOverlay && snapshot.showContinueAction;
        if (scrimDismissible) {
            stageHolder.setOnClickListener(v -> {
                if (!dismissing && currentSnapshot != null
                        && currentSnapshot.scrimOverlay && currentSnapshot.showContinueAction) {
                    callbacks.onContinue();
                }
            });
            stageHolder.setFocusable(false);
            contentFrame.setClickable(true);
            contentFrame.setFocusable(false);
        } else {
            stageHolder.setOnClickListener(null);
            stageHolder.setClickable(false);
            stageHolder.setFocusable(false);
            contentFrame.setClickable(false);
            contentFrame.setFocusable(false);
        }

        currentSnapshot = snapshot;
        webViewVersionText = (webViewVersion == null || webViewVersion.trim().isEmpty())
                ? "系统未提供版本" : webViewVersion.trim();

        if (lastScrimMode != snapshot.scrimOverlay) {
            lastScrimMode = snapshot.scrimOverlay;
            setBackground(StartupSurfaceDrawables.backdrop(snapshot.scrimOverlay));
        }

        // Update Fold Desk emblem state and focal hinge pulse
        emblemView.setVisualState(snapshot.tone, snapshot.animateHinge);
        emblemView.setHostActive(hostActive);

        // Update status pill and living dot
        statusPill.setBackground(StartupSurfaceDrawables.statusPill(density, snapshot.tone));
        statusDot.setBackground(StartupSurfaceDrawables.statusDot(dotColorFor(snapshot.tone)));
        statusBadgeText.setText(snapshot.badgeText);
        statusBadgeText.setTextColor(badgeInkFor(snapshot.tone));
        syncDotPulse(snapshot.animateHinge);

        // Show subtle mode chip when in compatible mode during startup, or in diagnostics when panel is open
        boolean showTopModeChip = snapshot.softwareMode && !snapshot.showDiagnostics;
        modeChipText.setVisibility(showTopModeChip ? VISIBLE : GONE);
        if (showTopModeChip) {
            modeChipText.setText(snapshot.modeLabel);
            modeChipText.setTextColor(StartupTokens.CHAMPAGNE_BADGE_INK);
            modeChipText.setBackground(StartupSurfaceDrawables.modeChip(density, true));
        }

        headlineView.setText(snapshot.headline);
        descriptionView.setText(snapshot.description);

        if (snapshot.reassurance != null && !snapshot.reassurance.isEmpty()) {
            reassuranceView.setText(snapshot.reassurance);
            reassuranceView.setVisibility(VISIBLE);
        } else {
            reassuranceView.setVisibility(GONE);
        }

        // Diagnostics strip
        diagnosticsBox.setVisibility(snapshot.showDiagnostics ? VISIBLE : GONE);
        if (snapshot.showDiagnostics) {
            diagModeValue.setText(snapshot.modeLabel);
            diagModeValue.setTextColor(snapshot.softwareMode ? StartupTokens.CHAMPAGNE_BADGE_INK : StartupTokens.INK_PRIMARY);
            diagWebViewValue.setText(webViewVersionText);
        }

        // Action deck hierarchy
        actionStack.setVisibility(snapshot.showActions ? VISIBLE : GONE);
        if (snapshot.showActions) {
            continueButton.setVisibility(snapshot.showContinueAction ? VISIBLE : GONE);
            switchModeButton.setText(snapshot.switchModeActionLabel);
            exitButton.setVisibility(snapshot.showExitAction ? VISIBLE : GONE);

            // In control panel: "继续使用" is primary, "重新载入" & "使用兼容/默认显示" are equal secondary surfaces.
            // In slow wait / failed: "重新载入" is primary (or elevated surface during slow wait), mode switch is secondary.
            if (snapshot.showContinueAction) {
                applyButtonStyle(continueButton, StartupSurfaceDrawables.ButtonStyle.PRIMARY);
                applyButtonStyle(reloadButton, StartupSurfaceDrawables.ButtonStyle.SURFACE);
                applyButtonStyle(switchModeButton, StartupSurfaceDrawables.ButtonStyle.SURFACE);
            } else if (snapshot.phase == StartupStateMachine.Phase.SLOW_WAIT) {
                applyButtonStyle(reloadButton, StartupSurfaceDrawables.ButtonStyle.SURFACE);
                applyButtonStyle(switchModeButton, StartupSurfaceDrawables.ButtonStyle.GHOST);
            } else {
                applyButtonStyle(reloadButton, StartupSurfaceDrawables.ButtonStyle.PRIMARY);
                applyButtonStyle(switchModeButton, StartupSurfaceDrawables.ButtonStyle.SURFACE);
            }
            applyButtonStyle(exitButton, StartupSurfaceDrawables.ButtonStyle.EXIT);
        }

        StartupLayoutMetrics nextMetrics = computeMetrics(getWidth(), getHeight(), snapshot.showActions);
        applyLayoutMetrics(nextMetrics);
        applyDetailSurfaceStyle(snapshot, nextMetrics);
    }

    boolean isCoveringWorkbench() {
        return getVisibility() == VISIBLE;
    }

    void dismiss(boolean animated, Runnable onFinished) {
        final int token = ++transitionToken;
        dismissing = true;
        // Keep the root overlay intercepting touches while still visibly fading out,
        // and only release clickable/accessibility coverage once visibility reaches GONE.
        setButtonsEnabled(false);
        stopDotPulse();
        emblemView.setHostActive(false);
        animate().cancel();
        animate().setListener(null);

        boolean runFade = animated && isAttachedToWindow() && getVisibility() == VISIBLE
                && ValueAnimator.areAnimatorsEnabled();
        if (!runFade) {
            finishDismiss(onFinished);
            return;
        }
        animate()
                .alpha(0f)
                .setDuration(StartupTokens.HANDOFF_FADE_MS)
                .setInterpolator(new PathInterpolator(0.16f, 1f, 0.3f, 1f))
                .setListener(new AnimatorListenerAdapter() {
                    @Override
                    public void onAnimationEnd(Animator animation) {
                        if (token != transitionToken) return;
                        animate().setListener(null);
                        finishDismiss(onFinished);
                    }
                })
                .start();
    }

    private void finishDismiss(Runnable onFinished) {
        setVisibility(GONE);
        setClickable(false);
        setFocusable(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        setAlpha(1f);
        if (onFinished != null) onFinished.run();
    }

    void setAnimationsActive(boolean active) {
        hostActive = active;
        emblemView.setHostActive(active && !dismissing && getVisibility() == VISIBLE);
        if (currentSnapshot != null && !dismissing && getVisibility() == VISIBLE) {
            syncDotPulse(currentSnapshot.animateHinge);
        } else {
            stopDotPulse();
        }
    }

    void dispose() {
        transitionToken++;
        dismissing = true;
        animate().cancel();
        animate().setListener(null);
        stopDotPulse();
        emblemView.dispose();
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        if (w <= 0 || h <= 0) return;
        boolean hasActions = currentSnapshot != null && currentSnapshot.showActions;
        StartupLayoutMetrics next = computeMetrics(w, h, hasActions);
        if (!next.structurallySameAs(currentMetrics)) {
            applyLayoutMetrics(next);
            if (currentSnapshot != null) {
                applyDetailSurfaceStyle(currentSnapshot, next);
            }
        }
    }

    @Override
    protected void onDetachedFromWindow() {
        stopDotPulse();
        super.onDetachedFromWindow();
    }

    private StartupLayoutMetrics computeMetrics(int widthPx, int heightPx, boolean hasActions) {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int wPx = widthPx > 0 ? widthPx : dm.widthPixels;
        int hPx = heightPx > 0 ? heightPx : dm.heightPixels;
        int widthDp = Math.round(wPx / density);
        int heightDp = Math.round(hPx / density);
        float fontScale = getResources().getConfiguration().fontScale;
        return StartupLayoutMetrics.compute(widthDp, heightDp, hasActions, fontScale);
    }

    private void applyLayoutMetrics(StartupLayoutMetrics m) {
        currentMetrics = m;
        stageHolder.setPadding(
                dp(m.paddingHorizontalDp),
                dp(m.paddingVerticalDp),
                dp(m.paddingHorizontalDp),
                dp(m.paddingVerticalDp));

        // Constrain outer content width cleanly so unfolded screens never stretch controls edge-to-edge
        LinearLayout.LayoutParams frameLp = (LinearLayout.LayoutParams) contentFrame.getLayoutParams();
        frameLp.width = dp(m.maxContentWidthDp);
        frameLp.gravity = Gravity.CENTER_HORIZONTAL;
        contentFrame.setLayoutParams(frameLp);
        contentFrame.setOrientation(m.splitColumns ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        contentFrame.setGravity(m.splitColumns ? Gravity.CENTER_VERTICAL : Gravity.CENTER_HORIZONTAL);

        // Brand emblem + title header arrangement
        LinearLayout.LayoutParams emblemLp = (LinearLayout.LayoutParams) emblemView.getLayoutParams();
        emblemLp.width = dp(m.emblemSizeDp);
        emblemLp.height = dp(m.emblemSizeDp);
        emblemLp.rightMargin = m.horizontalBrandHeader ? dp(12) : 0;
        emblemLp.bottomMargin = m.horizontalBrandHeader ? 0 : dp(10);
        emblemView.setLayoutParams(emblemLp);

        brandHeaderRow.setOrientation(m.horizontalBrandHeader ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        brandHeaderRow.setGravity(m.horizontalBrandHeader ? Gravity.CENTER_VERTICAL : Gravity.CENTER_HORIZONTAL);
        brandTextStack.setGravity(m.horizontalBrandHeader ? Gravity.START : Gravity.CENTER_HORIZONTAL);

        brandTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, m.brandTextSp);
        brandSubtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, m.subtitleTextSp);
        headlineView.setTextSize(TypedValue.COMPLEX_UNIT_SP, m.headlineTextSp);
        descriptionView.setTextSize(TypedValue.COMPLEX_UNIT_SP, m.bodyTextSp);
        reassuranceView.setTextSize(TypedValue.COMPLEX_UNIT_SP, m.metaTextSp);

        // Split-column vs single-column structure
        if (m.splitColumns) {
            LinearLayout.LayoutParams brandLp = new LinearLayout.LayoutParams(
                    0, ViewGroup.LayoutParams.WRAP_CONTENT, m.leftPaneWeight);
            brandLp.rightMargin = dp(m.columnGapDp / 2);
            brandLp.bottomMargin = 0;
            brandColumn.setLayoutParams(brandLp);
            brandColumn.setGravity(Gravity.CENTER_HORIZONTAL);

            splitDivider.setVisibility(VISIBLE);
            LinearLayout.LayoutParams divLp = new LinearLayout.LayoutParams(
                    Math.max(1, dp(1)), dp(m.mode == StartupLayoutMetrics.LayoutMode.SHORT_SPLIT ? 156 : 220));
            splitDivider.setLayoutParams(divLp);

            LinearLayout.LayoutParams detailLp = new LinearLayout.LayoutParams(
                    0, ViewGroup.LayoutParams.WRAP_CONTENT, m.rightPaneWeight);
            detailLp.leftMargin = dp(m.columnGapDp / 2);
            detailLp.topMargin = 0;
            detailPanel.setLayoutParams(detailLp);
        } else {
            LinearLayout.LayoutParams brandLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            brandLp.rightMargin = 0;
            brandLp.bottomMargin = dp(m.sectionGapDp);
            brandColumn.setLayoutParams(brandLp);
            brandColumn.setGravity(m.horizontalBrandHeader ? Gravity.START : Gravity.CENTER_HORIZONTAL);

            splitDivider.setVisibility(GONE);

            LinearLayout.LayoutParams detailLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            detailLp.leftMargin = 0;
            detailLp.topMargin = 0;
            detailPanel.setLayoutParams(detailLp);
        }

        // Place diagnostics in the left brand column in split layouts, below primary actions in
        // short-compact split-screen so recovery buttons stay immediately reachable above the fold,
        // and above actions in tall portrait layouts.
        reparentDiagnostics(m);
        layoutButtons(m);
    }

    private void reparentDiagnostics(StartupLayoutMetrics m) {
        boolean intoBrandColumn = m.splitColumns;
        boolean belowActions = m.mode == StartupLayoutMetrics.LayoutMode.SHORT_COMPACT;
        detachFromParent(diagnosticsBox);
        LinearLayout.LayoutParams diagLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        diagLp.topMargin = intoBrandColumn ? dp(16) : dp(12);
        if (intoBrandColumn) {
            brandColumn.addView(diagnosticsBox, diagLp);
        } else if (belowActions) {
            detailPanel.addView(diagnosticsBox, diagLp);
        } else {
            int actionIndex = detailPanel.indexOfChild(actionStack);
            if (actionIndex >= 0) {
                detailPanel.addView(diagnosticsBox, actionIndex, diagLp);
            } else {
                detailPanel.addView(diagnosticsBox, diagLp);
            }
        }
    }

    private void applyDetailSurfaceStyle(StartupStateMachine.Snapshot snapshot, StartupLayoutMetrics m) {
        boolean elevatedCard = snapshot.showActions || snapshot.showDiagnostics;
        if (elevatedCard) {
            detailPanel.setBackground(StartupSurfaceDrawables.panel(density, snapshot.tone));
            detailPanel.setPadding(
                    dp(m.panelPaddingHorizontalDp),
                    dp(m.panelPaddingVerticalDp),
                    dp(m.panelPaddingHorizontalDp),
                    dp(m.panelPaddingVerticalDp));
            badgeRow.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
            headlineView.setGravity(Gravity.START);
            descriptionView.setGravity(Gravity.START);
            reassuranceView.setGravity(Gravity.START);
        } else {
            // Fast launch stays open and spatial — no heavy boxed card wrapping a clean brand stage
            detailPanel.setBackground(null);
            detailPanel.setPadding(dp(4), 0, dp(4), 0);
            int align = m.splitColumns || m.horizontalBrandHeader ? Gravity.START : Gravity.CENTER_HORIZONTAL;
            badgeRow.setGravity(align | Gravity.CENTER_VERTICAL);
            headlineView.setGravity(align);
            descriptionView.setGravity(align);
            reassuranceView.setGravity(align);
        }
    }

    private void layoutButtons(StartupLayoutMetrics m) {
        int primaryH = dp(m.primaryButtonHeightDp);
        int secondaryH = dp(m.secondaryButtonHeightDp);
        int gap = dp(m.buttonGapDp);

        boolean controlPanel = currentSnapshot != null && currentSnapshot.showContinueAction;
        boolean sideBySideSecondary = m.twoColumnSecondaryActions;

        // Rebuild button hierarchy cleanly without detaching listeners
        detachFromParent(continueButton);
        detachFromParent(reloadButton);
        detachFromParent(switchModeButton);
        detachFromParent(exitButton);
        actionStack.removeAllViews();
        secondaryPairRow.removeAllViews();

        if (controlPanel) {
            LinearLayout.LayoutParams contLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            continueButton.setMinHeight(primaryH);
            continueButton.setMinimumHeight(primaryH);
            actionStack.addView(continueButton, contLp);

            configurePairRow(secondaryPairRow, reloadButton, switchModeButton, sideBySideSecondary, secondaryH, gap);
            LinearLayout.LayoutParams pairLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            pairLp.topMargin = gap;
            actionStack.addView(secondaryPairRow, pairLp);

            LinearLayout.LayoutParams exitLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            exitLp.topMargin = gap;
            exitButton.setMinHeight(secondaryH);
            exitButton.setMinimumHeight(secondaryH);
            actionStack.addView(exitButton, exitLp);
        } else {
            boolean showExit = currentSnapshot != null && currentSnapshot.showExitAction;
            if (sideBySideSecondary && !showExit) {
                // Slow-wait in wide/landscape: reload + switch mode sit cleanly side by side
                configurePairRow(secondaryPairRow, reloadButton, switchModeButton, true, secondaryH, gap);
                actionStack.addView(secondaryPairRow, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            } else {
                LinearLayout.LayoutParams reloadLp = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                reloadButton.setMinHeight(primaryH);
                reloadButton.setMinimumHeight(primaryH);
                actionStack.addView(reloadButton, reloadLp);

                if (sideBySideSecondary && showExit) {
                    configurePairRow(secondaryPairRow, switchModeButton, exitButton, true, secondaryH, gap);
                    LinearLayout.LayoutParams pairLp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    pairLp.topMargin = gap;
                    actionStack.addView(secondaryPairRow, pairLp);
                } else {
                    LinearLayout.LayoutParams switchLp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                    switchLp.topMargin = gap;
                    switchModeButton.setMinHeight(secondaryH);
                    switchModeButton.setMinimumHeight(secondaryH);
                    actionStack.addView(switchModeButton, switchLp);

                    if (showExit) {
                        LinearLayout.LayoutParams exitLp = new LinearLayout.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                        exitLp.topMargin = gap;
                        exitButton.setMinHeight(secondaryH);
                        exitButton.setMinimumHeight(secondaryH);
                        actionStack.addView(exitButton, exitLp);
                    }
                }
            }
        }
    }

    private void configurePairRow(
            LinearLayout pairRow,
            Button first,
            Button second,
            boolean horizontal,
            int minHeightPx,
            int gapPx) {
        pairRow.setOrientation(horizontal ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        first.setMinHeight(minHeightPx);
        first.setMinimumHeight(minHeightPx);
        second.setMinHeight(minHeightPx);
        second.setMinimumHeight(minHeightPx);

        if (horizontal) {
            LinearLayout.LayoutParams firstLp = new LinearLayout.LayoutParams(
                    0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            firstLp.rightMargin = gapPx / 2;
            LinearLayout.LayoutParams secondLp = new LinearLayout.LayoutParams(
                    0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            secondLp.leftMargin = gapPx - (gapPx / 2);
            pairRow.addView(first, firstLp);
            pairRow.addView(second, secondLp);
        } else {
            LinearLayout.LayoutParams firstLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            LinearLayout.LayoutParams secondLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            secondLp.topMargin = gapPx;
            pairRow.addView(first, firstLp);
            pairRow.addView(second, secondLp);
        }
    }

    private static void detachFromParent(View view) {
        if (view.getParent() instanceof ViewGroup) {
            ((ViewGroup) view.getParent()).removeView(view);
        }
    }

    private void setButtonsEnabled(boolean enabled) {
        continueButton.setEnabled(enabled);
        reloadButton.setEnabled(enabled);
        switchModeButton.setEnabled(enabled);
        exitButton.setEnabled(enabled);
    }

    private void syncDotPulse(boolean shouldPulse) {
        boolean run = shouldPulse && hostActive && !dismissing && ValueAnimator.areAnimatorsEnabled();
        if (run) {
            if (dotPulseAnimator == null) {
                dotPulseAnimator = ObjectAnimator.ofFloat(statusDot, View.ALPHA, 1f, 0.32f, 1f);
                dotPulseAnimator.setDuration(1300L);
                dotPulseAnimator.setRepeatCount(ValueAnimator.INFINITE);
            }
            if (!dotPulseAnimator.isStarted()) {
                dotPulseAnimator.start();
            }
        } else {
            stopDotPulse();
            statusDot.setAlpha(1f);
        }
    }

    private void stopDotPulse() {
        if (dotPulseAnimator != null) {
            dotPulseAnimator.cancel();
            dotPulseAnimator = null;
        }
    }

    private int dotColorFor(StartupStateMachine.Tone tone) {
        switch (tone) {
            case CHAMPAGNE: return StartupTokens.CHAMPAGNE;
            case ROSE: return StartupTokens.ROSE;
            case NEUTRAL: return StartupTokens.INK_SECONDARY;
            case SAPPHIRE:
            default: return StartupTokens.SAPPHIRE_BRIGHT;
        }
    }

    private int badgeInkFor(StartupStateMachine.Tone tone) {
        switch (tone) {
            case CHAMPAGNE: return StartupTokens.CHAMPAGNE_BADGE_INK;
            case ROSE: return StartupTokens.ROSE_BADGE_INK;
            case NEUTRAL: return StartupTokens.INK_PRIMARY;
            case SAPPHIRE:
            default: return StartupTokens.SAPPHIRE_BADGE_INK;
        }
    }

    private int dp(int amount) {
        return Math.round(density * amount);
    }
}

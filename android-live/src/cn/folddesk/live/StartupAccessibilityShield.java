package cn.folddesk.live;

import android.view.View;
import android.view.ViewGroup;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

/**
 * Shields the underlying LiveViewport and WebView subtree from TalkBack, uiautomator,
 * and focus traversal whenever the native startup/recovery/control overlay covers the screen,
 * and restores the exact original accessibility and focus attributes once the overlay finishes closing.
 */
final class StartupAccessibilityShield {
    interface ViewportTarget {
        int getImportantForAccessibility();
        void setImportantForAccessibility(int mode);
        int getDescendantFocusability();
        void setDescendantFocusability(int focusability);
        void clearFocusAndAccessibilityFocus();
    }

    interface WebTarget {
        int getImportantForAccessibility();
        void setImportantForAccessibility(int mode);
        int getFocusable();
        void setFocusable(int focusable);
        boolean isFocusableInTouchMode();
        void setFocusableInTouchMode(boolean focusableInTouchMode);
        void clearFocusAndAccessibilityFocus();
    }

    interface TreeNotifier {
        void notifyAccessibilityTreeChanged();
    }

    private final ViewportTarget viewport;
    private final TreeNotifier notifier;
    private WebTarget web;

    private boolean shielded;
    private boolean viewportSaved;
    private int savedViewportA11y;
    private int savedViewportFocusability;

    private boolean webSaved;
    private int savedWebA11y;
    private int savedWebFocusable;
    private boolean savedWebFocusableInTouchMode;

    StartupAccessibilityShield(ViewGroup viewportView, View rootView) {
        this(wrapViewport(viewportView), wrapNotifier(rootView));
    }

    StartupAccessibilityShield(ViewportTarget viewport, TreeNotifier notifier) {
        this.viewport = viewport;
        this.notifier = notifier;
    }

    boolean isShielded() {
        return shielded;
    }

    /**
     * Registers a newly created WebView. If the native overlay is currently covering the workbench,
     * its original accessibility/focus settings are captured and shielded immediately.
     */
    void attachWebView(View webView) {
        attachWebTarget(webView == null ? null : wrapWeb(webView));
    }

    void attachWebTarget(WebTarget nextWeb) {
        this.web = nextWeb;
        this.webSaved = false;
        if (shielded && nextWeb != null) {
            applyWebShield(nextWeb);
            notifyTreeChanged();
        }
    }

    /**
     * Clears references to a WebView being disposed without disturbing the saved viewport baseline.
     */
    void detachWebView() {
        this.web = null;
        this.webSaved = false;
    }

    /**
     * Applies (or maintains) the accessibility & focus shield while the native overlay is visible
     * or fading out. Idempotent: repeated calls never clobber the saved pre-shield settings.
     */
    void engage() {
        boolean changed = false;
        if (!shielded) {
            shielded = true;
            changed = true;
        }
        if (viewport != null) {
            if (!viewportSaved) {
                savedViewportA11y = viewport.getImportantForAccessibility();
                savedViewportFocusability = viewport.getDescendantFocusability();
                viewportSaved = true;
                changed = true;
            }
            applyViewportShield(viewport);
        }
        if (web != null) {
            if (!webSaved) {
                changed = true;
            }
            applyWebShield(web);
        }
        if (changed) {
            notifyTreeChanged();
        }
    }

    /**
     * Restores the exact original accessibility & focus settings of LiveViewport and WebView
     * once the native overlay has fully closed (GONE).
     */
    void release() {
        if (!shielded) return;
        shielded = false;
        if (viewport != null && viewportSaved) {
            viewport.setImportantForAccessibility(savedViewportA11y);
            viewport.setDescendantFocusability(savedViewportFocusability);
            viewportSaved = false;
        }
        if (web != null && webSaved) {
            web.setImportantForAccessibility(savedWebA11y);
            web.setFocusable(savedWebFocusable);
            web.setFocusableInTouchMode(savedWebFocusableInTouchMode);
            webSaved = false;
        }
        notifyTreeChanged();
    }

    void dispose() {
        shielded = false;
        viewportSaved = false;
        webSaved = false;
        web = null;
    }

    private void applyViewportShield(ViewportTarget target) {
        target.clearFocusAndAccessibilityFocus();
        target.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        target.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
    }

    private void applyWebShield(WebTarget target) {
        if (!webSaved) {
            savedWebA11y = target.getImportantForAccessibility();
            savedWebFocusable = target.getFocusable();
            savedWebFocusableInTouchMode = target.isFocusableInTouchMode();
            webSaved = true;
        }
        target.clearFocusAndAccessibilityFocus();
        target.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        target.setFocusable(View.NOT_FOCUSABLE);
        target.setFocusableInTouchMode(false);
    }

    private void notifyTreeChanged() {
        if (notifier != null) {
            notifier.notifyAccessibilityTreeChanged();
        }
    }

    private static void clearFocusSafe(View view) {
        if (view.hasFocus()) {
            view.clearFocus();
        }
        if (view.isAccessibilityFocused()) {
            view.performAccessibilityAction(AccessibilityNodeInfo.ACTION_CLEAR_ACCESSIBILITY_FOCUS, null);
        }
    }

    private static ViewportTarget wrapViewport(final ViewGroup view) {
        if (view == null) return null;
        return new ViewportTarget() {
            @Override public int getImportantForAccessibility() { return view.getImportantForAccessibility(); }
            @Override public void setImportantForAccessibility(int mode) { view.setImportantForAccessibility(mode); }
            @Override public int getDescendantFocusability() { return view.getDescendantFocusability(); }
            @Override public void setDescendantFocusability(int focusability) { view.setDescendantFocusability(focusability); }
            @Override public void clearFocusAndAccessibilityFocus() { clearFocusSafe(view); }
        };
    }

    private static WebTarget wrapWeb(final View view) {
        return new WebTarget() {
            @Override public int getImportantForAccessibility() { return view.getImportantForAccessibility(); }
            @Override public void setImportantForAccessibility(int mode) { view.setImportantForAccessibility(mode); }
            @Override public int getFocusable() { return view.getFocusable(); }
            @Override public void setFocusable(int focusable) { view.setFocusable(focusable); }
            @Override public boolean isFocusableInTouchMode() { return view.isFocusableInTouchMode(); }
            @Override public void setFocusableInTouchMode(boolean focusableInTouchMode) { view.setFocusableInTouchMode(focusableInTouchMode); }
            @Override public void clearFocusAndAccessibilityFocus() { clearFocusSafe(view); }
        };
    }

    private static TreeNotifier wrapNotifier(final View rootView) {
        if (rootView == null) return null;
        return () -> rootView.sendAccessibilityEvent(AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED);
    }
}

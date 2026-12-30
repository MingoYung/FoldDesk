package cn.folddesk.live;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.widget.FrameLayout;

/**
 * Video and controls always use the real window axes. A child transform cannot
 * rotate an IME, which is a separate system window. In multi-window mode the
 * system may defer our direction, so never compensate with a second rotation.
 */
final class LiveViewport extends FrameLayout {
    private static final String WINDOW_MODE = "windowDirection";
    private final Activity owner;
    private final SharedPreferences preferences;

    LiveViewport(Activity owner) {
        super(owner);
        this.owner = owner;
        preferences = owner.getPreferences(Context.MODE_PRIVATE);
    }

    void restoreDirection() {
        // Warm up the window behind the splash. On upgrade the first ready
        // title carries the existing WebView preference, including landscape.
        requestDirection(preferences.getString(WINDOW_MODE, null));
    }

    void setDirection(String direction) {
        if (!requestDirection(direction)) return;
        if (!direction.equals(preferences.getString(WINDOW_MODE, null))) {
            preferences.edit().putString(WINDOW_MODE, direction).apply();
        }
    }

    private boolean requestDirection(String direction) {
        final int requested;
        if ("landscape".equals(direction)) requested = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE;
        else if ("portrait".equals(direction)) requested = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        else return false;

        if (owner.getRequestedOrientation() != requested) {
            owner.setRequestedOrientation(requested);
        }
        return true;
    }
}

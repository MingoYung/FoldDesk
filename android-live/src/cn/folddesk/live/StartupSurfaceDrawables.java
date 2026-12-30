package cn.folddesk.live;

import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;

/**
 * Factory for Obsidian Studio native Android drawables: atmospheric radial studio backdrop,
 * elevated titanium instrument panel, semantic status pills, and tactile RippleDrawable buttons.
 */
final class StartupSurfaceDrawables {
    private StartupSurfaceDrawables() {}

    enum ButtonStyle {
        PRIMARY,
        SURFACE,
        GHOST,
        EXIT
    }

    static Drawable backdrop(boolean scrimMode) {
        return new ObsidianBackdropDrawable(scrimMode);
    }

    static Drawable panel(float density, StartupStateMachine.Tone tone) {
        float radius = StartupTokens.PANEL_RADIUS_DP * density;
        int strokePx = Math.max(1, Math.round(density));
        int strokeColor;
        switch (tone) {
            case CHAMPAGNE:
                strokeColor = StartupTokens.CHAMPAGNE_BADGE_LINE;
                break;
            case ROSE:
                strokeColor = StartupTokens.ROSE_BADGE_LINE;
                break;
            case SAPPHIRE:
                strokeColor = 0x457BC4FF;
                break;
            case NEUTRAL:
            default:
                strokeColor = StartupTokens.LINE_SUBTLE;
                break;
        }
        GradientDrawable body = new GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{StartupTokens.SURFACE_TOP, StartupTokens.SURFACE_BOTTOM});
        body.setCornerRadius(radius);
        body.setStroke(strokePx, strokeColor);
        return body;
    }

    static Drawable statusPill(float density, StartupStateMachine.Tone tone) {
        int bg;
        int rim;
        switch (tone) {
            case CHAMPAGNE:
                bg = StartupTokens.CHAMPAGNE_BADGE_BG;
                rim = StartupTokens.CHAMPAGNE_BADGE_LINE;
                break;
            case ROSE:
                bg = StartupTokens.ROSE_BADGE_BG;
                rim = StartupTokens.ROSE_BADGE_LINE;
                break;
            case NEUTRAL:
                bg = 0x16FFFFFF;
                rim = StartupTokens.LINE_SUBTLE;
                break;
            case SAPPHIRE:
            default:
                bg = StartupTokens.SAPPHIRE_BADGE_BG;
                rim = StartupTokens.SAPPHIRE_BADGE_LINE;
                break;
        }
        GradientDrawable pill = new GradientDrawable();
        pill.setShape(GradientDrawable.RECTANGLE);
        pill.setCornerRadius(999f * density);
        pill.setColor(bg);
        pill.setStroke(Math.max(1, Math.round(density)), rim);
        return pill;
    }

    static Drawable modeChip(float density, boolean softwareMode) {
        GradientDrawable chip = new GradientDrawable();
        chip.setShape(GradientDrawable.RECTANGLE);
        chip.setCornerRadius(999f * density);
        if (softwareMode) {
            chip.setColor(StartupTokens.CHAMPAGNE_BADGE_BG);
            chip.setStroke(Math.max(1, Math.round(density)), StartupTokens.CHAMPAGNE_BADGE_LINE);
        } else {
            chip.setColor(0x12FFFFFF);
            chip.setStroke(Math.max(1, Math.round(density)), StartupTokens.LINE_FAINT);
        }
        return chip;
    }

    static Drawable statusDot(int color) {
        GradientDrawable dot = new GradientDrawable();
        dot.setShape(GradientDrawable.OVAL);
        dot.setColor(color);
        return dot;
    }

    static Drawable diagnosticsBox(float density) {
        GradientDrawable box = new GradientDrawable();
        box.setShape(GradientDrawable.RECTANGLE);
        box.setCornerRadius(12f * density);
        box.setColor(0x52090C12);
        box.setStroke(Math.max(1, Math.round(density)), StartupTokens.LINE_FAINT);
        return box;
    }

    static Drawable button(float density, ButtonStyle style) {
        float radius = StartupTokens.BUTTON_RADIUS_DP * density;
        int strokePx = Math.max(1, Math.round(density));
        int focusStrokePx = Math.max(2, Math.round(2f * density));

        Drawable normal = buildButtonLayer(radius, strokePx, style, false);
        Drawable focused = buildButtonLayer(radius, focusStrokePx, style, true);

        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, focused);
        states.addState(new int[]{}, normal);

        GradientDrawable mask = new GradientDrawable();
        mask.setShape(GradientDrawable.RECTANGLE);
        mask.setCornerRadius(radius);
        mask.setColor(0xFFFFFFFF);

        int rippleColor = style == ButtonStyle.PRIMARY ? StartupTokens.RIPPLE_LIGHT : StartupTokens.RIPPLE_SAPPHIRE;
        return new RippleDrawable(ColorStateList.valueOf(rippleColor), states, mask);
    }

    private static Drawable buildButtonLayer(float radius, int strokePx, ButtonStyle style, boolean focused) {
        GradientDrawable fill;
        int rim;
        switch (style) {
            case PRIMARY:
                fill = new GradientDrawable(
                        GradientDrawable.Orientation.TOP_BOTTOM,
                        new int[]{StartupTokens.BTN_PRIMARY_TOP, StartupTokens.BTN_PRIMARY_BOTTOM});
                rim = focused ? StartupTokens.INK_ON_PRIMARY : StartupTokens.BTN_PRIMARY_RIM;
                break;
            case SURFACE:
                fill = new GradientDrawable(
                        GradientDrawable.Orientation.TOP_BOTTOM,
                        new int[]{StartupTokens.BTN_SURFACE_TOP, StartupTokens.BTN_SURFACE_BOTTOM});
                rim = focused ? StartupTokens.FOCUS_RING : StartupTokens.BTN_SURFACE_RIM;
                break;
            case EXIT:
                fill = new GradientDrawable();
                fill.setColor(StartupTokens.BTN_EXIT_BG);
                rim = focused ? StartupTokens.ROSE : StartupTokens.BTN_EXIT_RIM;
                break;
            case GHOST:
            default:
                fill = new GradientDrawable();
                fill.setColor(StartupTokens.BTN_GHOST_BG);
                rim = focused ? StartupTokens.FOCUS_RING : StartupTokens.BTN_GHOST_RIM;
                break;
        }
        fill.setCornerRadius(radius);
        fill.setStroke(strokePx, rim);

        if (style == ButtonStyle.PRIMARY || style == ButtonStyle.SURFACE) {
            // Subtle top specular highlight inset (matching desk.css .pill-btn)
            GradientDrawable sheen = new GradientDrawable(
                    GradientDrawable.Orientation.TOP_BOTTOM,
                    new int[]{style == ButtonStyle.PRIMARY ? 0x26FFFFFF : 0x16FFFFFF, 0x00FFFFFF});
            sheen.setCornerRadius(radius);
            LayerDrawable layers = new LayerDrawable(new Drawable[]{fill, sheen});
            layers.setLayerInset(1, strokePx, strokePx, strokePx, Math.max(2, strokePx * 10));
            return layers;
        }
        return fill;
    }

    private static final class ObsidianBackdropDrawable extends Drawable {
        private final boolean scrimMode;
        private final Paint basePaint = new Paint();
        private final Paint sapphireAuraPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint champagneAuraPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

        ObsidianBackdropDrawable(boolean scrimMode) {
            this.scrimMode = scrimMode;
        }

        @Override
        protected void onBoundsChange(Rect bounds) {
            super.onBoundsChange(bounds);
            float w = Math.max(1, bounds.width());
            float h = Math.max(1, bounds.height());
            if (scrimMode) {
                basePaint.setShader(null);
                basePaint.setColor(StartupTokens.BG_SCRIM);
                sapphireAuraPaint.setShader(new RadialGradient(
                        w * 0.5f, h * 0.25f, Math.max(w, h) * 0.65f,
                        new int[]{0x224EA1FF, 0x0007090D},
                        new float[]{0f, 1f},
                        Shader.TileMode.CLAMP));
                champagneAuraPaint.setShader(null);
                return;
            }
            basePaint.setShader(new LinearGradient(
                    0f, 0f, 0f, h,
                    new int[]{StartupTokens.BG_CANVAS, StartupTokens.BG_VOID},
                    new float[]{0f, 1f},
                    Shader.TileMode.CLAMP));
            sapphireAuraPaint.setShader(new RadialGradient(
                    w * 0.28f, h * 0.24f, Math.max(w, h) * 0.68f,
                    new int[]{0x213E86F5, 0x0A1E4DB7, 0x0007090D},
                    new float[]{0f, 0.52f, 1f},
                    Shader.TileMode.CLAMP));
            champagneAuraPaint.setShader(new RadialGradient(
                    w * 0.78f, h * 0.74f, Math.max(w, h) * 0.58f,
                    new int[]{0x14F0BE74, 0x0007090D},
                    new float[]{0f, 1f},
                    Shader.TileMode.CLAMP));
        }

        @Override
        public void draw(Canvas canvas) {
            Rect b = getBounds();
            canvas.drawRect(b, basePaint);
            if (sapphireAuraPaint.getShader() != null) {
                canvas.drawRect(b, sapphireAuraPaint);
            }
            if (champagneAuraPaint.getShader() != null) {
                canvas.drawRect(b, champagneAuraPaint);
            }
        }

        @Override public void setAlpha(int alpha) { basePaint.setAlpha(alpha); }
        @Override public void setColorFilter(ColorFilter cf) { basePaint.setColorFilter(cf); }
        @SuppressWarnings("deprecation")
        @Override public int getOpacity() { return scrimMode ? PixelFormat.TRANSLUCENT : PixelFormat.OPAQUE; }
    }
}
